import { useEffect, useRef, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { BlockState } from '@socio/plugin-ui/blocks';
import { DASHBOARD_ROUTE_CODES, DASHBOARD_RUN_CODES } from '@socio/shared/dashboards/api';
import { formatExact } from '@socio/shared/dashboards/blocks';
import type {
    DashboardExplainRowsBody,
    DashboardExplainRowsResponse,
    ExplainedField,
    ExplainedRead,
    ExplainedRow,
    ExplainedRows,
} from '@socio/shared/dashboards/explain';
import { unitColumn } from '@socio/shared/dashboards/explain-lines';
import { addsUp, rowAmounts, rowDay } from '@socio/shared/dashboards/explain-rows';
import type { ParamValues } from '@socio/shared/dashboards/resolve';
import type { FieldDisplay, ViewFile, ViewUser } from '@socio/shared/dataset-views/contract';

import { useErrorText } from '../../i18n/error-text';
import { useInlinedOrOnDemand } from '../../i18n/on-demand';
import { api, ApiError } from '../../lib/api';
import { useCellText } from '../dataspace/views/ViewTable';

/** The one row of a block that was asked about isn't in it any more. */
export const isRowGone = (failure: unknown) =>
    failure instanceof ApiError && failure.code === DASHBOARD_ROUTE_CODES.rowNotFound;

/** The rows shown at first, and with each "Show more": they are all read at once. */
const STEP = 50;
/** Shown at first of each of a ratio's two lists, so that the second is near. */
const FIRST_OF_TWO = 10;

/** What to ask for rows with: what the figure above them was asked with. */
export interface RowsAsked {
    dashboardId: string;
    body: Pick<DashboardExplainRowsBody, 'block' | 'metric' | 'row'> & { params: ParamValues };
    /** The panel is open; while it slides away its rows stay, and nothing is asked for. */
    open: boolean;
    /** The dashboard's version the figure is of. */
    version: number;
    /** The dashboard, or what this person may see of it, has changed since: the figure is asked for again. */
    onStale: () => void;
    /** The server refused them: the page checks that the dashboard may still be read. */
    onRefused: (error: unknown) => void;
}

type Answer = DashboardExplainRowsResponse['answer'] | { failure: unknown };

/** The rows one read of the figure is made of. Asked for when they show, and no longer once they don't. */
export function ExplainRows({
    asked,
    read,
    at,
    ofTwo = false,
}: {
    asked: RowsAsked;
    read: ExplainedRead;
    at: 0 | 1;
    ofTwo?: boolean;
}) {
    const { t } = useTranslation(['dashboards', 'dataspace.views']);
    const ready = useInlinedOrOnDemand(['dataspace.views']);
    const errorText = useErrorText(['dashboards', 'dataspace']);
    const [answer, setAnswer] = useState<Answer>();
    const [tries, setTries] = useState(0);
    const { dashboardId, open, version } = asked;
    const body = JSON.stringify({ ...asked.body, read: at });
    const latest = useRef(asked);
    latest.current = asked;
    useEffect(() => {
        if (!open) {
            return;
        }
        setAnswer(undefined);
        const ended = new AbortController();
        api<DashboardExplainRowsResponse>(
            `/dashboards/${encodeURIComponent(dashboardId)}/explain/rows`,
            'POST',
            JSON.parse(body),
            ended.signal,
        ).then(
            (response) => {
                if (ended.signal.aborted) {
                    return;
                }
                setAnswer(response.answer);
                if (response.version !== version || response.answer.status === 'no_access') {
                    latest.current.onStale();
                }
            },
            (failure: unknown) => {
                if (!ended.signal.aborted) {
                    setAnswer({ failure });
                    if (isRowGone(failure)) {
                        latest.current.onStale();
                    } else {
                        latest.current.onRefused(failure);
                    }
                }
            },
        );
        return () => ended.abort();
    }, [open, dashboardId, body, version, tries]);

    const again = () => setTries((n) => n + 1);
    if (!answer || !ready) {
        return (
            <div className="explain-waiting" aria-busy="true">
                <span className="sr-only">{t('dashboards:explain.rows.loading')}</span>
                <i />
                <i />
            </div>
        );
    }
    if ('status' in answer && answer.status === 'ok') {
        return <List read={read} answer={answer} first={ofTwo ? FIRST_OF_TWO : STEP} />;
    }
    if ('status' in answer && answer.status === 'recorded') {
        return <p className="explain-quiet">{t('dashboards:explain.recorded.no-rows')}</p>;
    }
    const code = 'code' in answer ? answer.code : undefined;
    if (code === DASHBOARD_RUN_CODES.queryTimeout || code === DASHBOARD_RUN_CODES.analyticsTimeout) {
        // Asking again would take as long.
        return <p className="explain-quiet">{t('dashboards:explain.rows.too-many')}</p>;
    }
    const failure =
        'failure' in answer ? answer.failure : new ApiError(('message' in answer && answer.message) || '', 200, code);
    return (
        <BlockState
            compact
            state={{
                status: 'error',
                message: errorText(failure, t('dashboards:explain.rows.error')),
                onRetry: again,
            }}
        />
    );
}

function List({ read, answer, first }: { read: ExplainedRead; answer: ExplainedRows; first: number }) {
    const { t } = useTranslation(['dashboards']);
    const [shown, setShown] = useState(first);
    const body = useRef<HTMLTableSectionElement>(null);
    /** The first row "Show more" brought, which gets the focus: the button may be gone. */
    const next = useRef<number>(undefined);
    useEffect(() => {
        if (next.current !== undefined) {
            body.current?.rows[next.current]?.focus();
            next.current = undefined;
        }
    }, [shown]);
    const { rows, truncated, total } = answer;
    const amounts = rows.some((row) => rowAmounts(read, row).length > 0);
    if (!rows.length) {
        return <p className="explain-quiet">{t('dashboards:explain.rows.none')}</p>;
    }
    const counted = rows.filter((row) => row.counted).length;
    const value = formatExact(read.value, unitColumn(read.unit));
    // Of all there are: the rows without an amount come last, so a list that is cut may show none.
    const without = !amounts ? 0 : truncated ? (total ? total.rows - total.counted : 0) : rows.length - counted;
    const more = t('dashboards:explain.rows.more-without', { count: without });
    const summed = !truncated && amounts && addsUp(read, answer);
    const says = truncated
        ? total
            ? t('dashboards:explain.rows.first-of', { count: rows.length, total: total.rows })
            : t('dashboards:explain.rows.first', { count: rows.length })
        : !summed
          ? t('dashboards:explain.rows.all', { count: rows.length })
          : counted < rows.length
            ? t('dashboards:explain.rows.with-amount-add-up', { count: counted, value, more })
            : t('dashboards:explain.rows.add-up', { count: rows.length, value });
    return (
        <div className="explain-rows">
            <p className="explain-quiet">
                {says}
                {without > 0 && !summed && ` ${t('dashboards:explain.rows.without', { count: without })}`}
            </p>
            <table>
                <thead className="sr-only">
                    <tr>
                        <th scope="col">{t('dashboards:explain.rows.row')}</th>
                        {amounts && <th scope="col">{t('dashboards:explain.rows.amount')}</th>}
                    </tr>
                </thead>
                <tbody ref={body}>
                    {rows.slice(0, shown).map((row, i) => (
                        // The list is read once and never changes its order.
                        // oxlint-disable-next-line react/no-array-index-key -- a row is its place
                        <tr key={i} tabIndex={-1}>
                            <Name row={row} answer={answer} />
                            {amounts && <Amounts row={row} read={read} />}
                        </tr>
                    ))}
                </tbody>
            </table>
            {rows.length > shown && (
                <button
                    type="button"
                    className="explain-more"
                    onClick={() => {
                        next.current = shown;
                        setShown(shown + STEP);
                    }}
                >
                    {t('dashboards:explain.rows.more', { count: Math.min(STEP, rows.length - shown) })}
                </button>
            )}
        </div>
    );
}

/** What the table calls a row, or its key; and the day it counts on, in the dashboard's time zone. */
function Name({ row, answer }: { row: ExplainedRow; answer: ExplainedRows }) {
    const { t } = useTranslation(['dashboards']);
    const text = useCellText(
        (answer.users ?? {}) as Record<string, ViewUser>,
        (answer.files ?? {}) as Record<string, ViewFile>,
    );
    const has = ({ field }: ExplainedField) => Object.hasOwn(row.values, field);
    const { title } = answer;
    const titled = title && has(title) ? text(row.values[title.field], title as FieldDisplay) : '';
    const key = answer.key
        .filter(has)
        .map((field) => text(row.values[field.field], field as FieldDisplay))
        .join(', ');
    const day = rowDay(row, answer);
    return (
        <th scope="row">
            {titled || <span className="explain-key">{key || t('dashboards:explain.rows.unnamed')}</span>}
            {day && <span className="explain-day">{day}</span>}
        </th>
    );
}

function Amounts({ row, read }: { row: ExplainedRow; read: ExplainedRead }) {
    const { t } = useTranslation(['dashboards']);
    return (
        <td>
            {rowAmounts(read, row).map(({ label, value, unit }) => {
                const amount =
                    value === null ? (
                        <span className="explain-key">{t('dashboards:explain.rows.no-amount')}</span>
                    ) : (
                        formatExact(value, unitColumn(unit))
                    );
                return (
                    <div key={label ?? ''}>
                        {label && <span className="explain-key">{label} </span>}
                        {amount}
                    </div>
                );
            })}
        </td>
    );
}
