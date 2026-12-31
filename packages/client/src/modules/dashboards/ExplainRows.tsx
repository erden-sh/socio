import { useEffect, useRef, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { BlockState } from '@socio/plugin-ui/blocks';
import { DASHBOARD_RUN_CODES } from '@socio/shared/dashboards/api';
import { formatExact } from '@socio/shared/dashboards/blocks';
import type {
    DashboardExplainRowsResponse,
    ExplainedField,
    ExplainedRead,
    ExplainedRow,
    ExplainedRows,
} from '@socio/shared/dashboards/explain';
import { measureLabel, unitColumn } from '@socio/shared/dashboards/explain-lines';
import { addsUp, rowAmounts, rowDay } from '@socio/shared/dashboards/explain-rows';
import type { FieldDisplay, ViewFile, ViewUser } from '@socio/shared/dataset-views/contract';

import { useErrorText } from '../../i18n/error-text';
import { useInlinedOrOnDemand } from '../../i18n/on-demand';
import { useCellText } from '../dataspace/views/ViewTable';

import { useReaderWords } from './block-error';
import { useExplained, type FigureAsked } from './explain-asked';

/** The rows shown at first, and with each "Show more": they are all read at once. */
const STEP = 50;
/** Shown at first of each of a ratio's two lists, so that the second is near. */
const FIRST_OF_TWO = 10;

/** The rows one read of the figure is made of. Asked for when they show, and no longer once they don't. */
export function ExplainRows({
    asked,
    read,
    at,
    ofTwo = false,
    lacking,
    onListed,
}: {
    asked: FigureAsked;
    read: ExplainedRead;
    at: 0 | 1;
    ofTwo?: boolean;
    /** Only those without an amount for one of these measures. */
    lacking?: string[] | undefined;
    /** They are on the page. */
    onListed?: () => void;
}) {
    const { t } = useTranslation(['dashboards', 'dataspace.views']);
    const ready = useInlinedOrOnDemand(['dataspace.views']);
    const errorText = useErrorText(['dashboards', 'dataspace']);
    const readerWords = useReaderWords();
    const { answer, again } = useExplained<DashboardExplainRowsResponse>(
        lacking ? { ...asked, body: { ...asked.body, lacking } } : asked,
        'rows',
        at,
    );
    const there = ready && !!answer;
    const listed = useRef(onListed);
    listed.current = onListed;
    useEffect(() => {
        if (there) {
            listed.current?.();
        }
    }, [there]);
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
        return <List read={read} answer={answer} first={ofTwo ? FIRST_OF_TWO : STEP} lacking={!!lacking} />;
    }
    if ('status' in answer && answer.status === 'recorded') {
        return <p className="explain-quiet">{t('dashboards:explain.recorded.no-rows')}</p>;
    }
    const code = 'code' in answer ? answer.code : undefined;
    if (code === DASHBOARD_RUN_CODES.queryTimeout || code === DASHBOARD_RUN_CODES.analyticsTimeout) {
        // Asking again would take as long.
        return <p className="explain-quiet">{t('dashboards:explain.rows.too-many')}</p>;
    }
    const said =
        'failure' in answer
            ? errorText(answer.failure, '')
            : readerWords(code, 'message' in answer ? answer.message : undefined);
    return (
        <BlockState
            compact
            state={{
                status: 'error',
                message: said || t('dashboards:explain.rows.error'),
                onRetry: again,
            }}
        />
    );
}

/** A column's own name, or what it is called in the table, written as words. */
const headingOf = ({ field, label }: ExplainedField) => (label === field ? measureLabel(field) : label);

function List({
    read,
    answer,
    first,
    lacking,
}: {
    read: ExplainedRead;
    answer: ExplainedRows;
    first: number;
    lacking: boolean;
}) {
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
    const headings = [
        answer.title ? [answer.title] : answer.key,
        [answer.also, answer.about, answer.dates.length === 1 ? answer.dates[0] : undefined],
    ].map((some) => some.flatMap((one) => (one ? headingOf(one) : [])));
    if (answer.dates.length > 1) {
        headings[1]!.push(t('dashboards:explain.rows.date'));
    }
    /** How many of a list lack an amount; of one that has only such rows, that says nothing of its order. */
    const without =
        lacking || !amounts ? 0 : truncated ? (total ? total.rows - total.counted : 0) : rows.length - counted;
    const more = t('dashboards:explain.rows.more-without', { count: without });
    const summed = !truncated && amounts && addsUp(read, answer);
    /** What a level's rows are sorted by, the oldest first; said of more than one. */
    const by = answer.oldestFirst && rows.length > 1 && answer.dates[0] ? headingOf(answer.dates[0]) : undefined;
    // Those without an amount come after the others, however old they are.
    const end = by && without > 0 && t('dashboards:explain.rows.at-end', { count: without });
    const count = rows.length;
    const lacks = without > 0 && t('dashboards:explain.rows.without', { count: without });
    /** How many are on the page: "Show more" brings the others. */
    const listed = Math.min(shown, count);
    const cut = () =>
        !total
            ? [t('dashboards:explain.rows.first', { count: listed })]
            : by && !without
              ? [t('dashboards:explain.rows.oldest-of', { count: listed, total: total.rows, by })]
              : by && listed <= total.counted
                ? [t('dashboards:explain.rows.oldest-of-amounts', { count: listed, total: total.counted, by })]
                : [t('dashboards:explain.rows.first-of', { count: listed, total: total.rows }), lacks];
    const oldest = by && t('dashboards:explain.rows.oldest-first', { by });
    const whole = () =>
        lacking
            ? [t('dashboards:explain.rows.without', { count }), oldest]
            : by
              ? [t('dashboards:explain.rows.all-oldest', { count, by }), end]
              : [t('dashboards:explain.rows.all', { count }), lacks];
    const sum = () =>
        counted === count
            ? [t('dashboards:explain.rows.add-up', { count, value }), oldest]
            : by
              ? [t('dashboards:explain.rows.with-amount-add-up-oldest', { count: counted, value, by }), end]
              : [t('dashboards:explain.rows.with-amount-add-up', { count: counted, value, more })];
    const says = truncated ? cut() : summed && !lacking ? sum() : whole();
    return (
        <div className="explain-rows">
            <p className="explain-quiet">{says.filter(Boolean).join(' ')}</p>
            <table>
                <thead>
                    <tr>
                        <th scope="col">
                            {headings[0]!.join(', ') || t('dashboards:explain.rows.row')}
                            {headings[1]!.length > 0 && <span className="explain-day">{headings[1]!.join(' · ')}</span>}
                        </th>
                        {amounts && <th scope="col">{t('dashboards:explain.rows.amount')}</th>}
                    </tr>
                </thead>
                <tbody ref={body}>
                    {rows.slice(0, shown).map((row, i) => (
                        // The list is read once and never changes its order.
                        // oxlint-disable-next-line react/no-array-index-key -- a row is its place
                        <tr key={i} tabIndex={-1}>
                            <Name row={row} answer={answer} />
                            {amounts && <Amounts row={row} read={read} apart={lacking} />}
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
    const { also } = answer;
    const named = title && has(title) ? text(row.values[title.field], title as FieldDisplay) : '';
    const titled = named && title && answer.numbered ? `${title.label} ${String(row.values[title.field])}` : named;
    const key = answer.key
        .filter(has)
        .map((field) => text(row.values[field.field], field as FieldDisplay))
        .join(', ');
    const beside = also && has(also) ? text(row.values[also.field], also as FieldDisplay) : '';
    const { about } = answer;
    const who = about && has(about) ? text(row.values[about.field], about as FieldDisplay) : '';
    const day = rowDay(row, answer);
    const under = [beside, who, day].filter(Boolean).join(' · ');
    return (
        <th scope="row">
            {titled || <span className="explain-key">{key || t('dashboards:explain.rows.unnamed')}</span>}
            {under && <span className="explain-day">{under}</span>}
        </th>
    );
}

function Amounts({ row, read, apart }: { row: ExplainedRow; read: ExplainedRead; apart: boolean }) {
    const { t } = useTranslation(['dashboards']);
    return (
        <td>
            {rowAmounts(read, row, apart).map(({ label, value, unit }) => {
                if (value === null) {
                    return (
                        <div key={label ?? ''} className="explain-key">
                            {label
                                ? t('dashboards:explain.rows.no-amount-of', { label })
                                : t('dashboards:explain.rows.no-amount')}
                        </div>
                    );
                }
                return (
                    <div key={label ?? ''}>
                        {label && <span className="explain-key">{label} </span>}
                        {formatExact(value, unitColumn(unit))}
                    </div>
                );
            })}
        </td>
    );
}
