import { ChevronRight } from 'lucide-react';
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { useTranslation } from '@socio/i18n/react';
import {
    cellText,
    change,
    columnOf,
    figure,
    formatFigure,
    formatRatio,
    rowLabel,
    rowPartial,
    shortCut,
    stepOf,
    tableRowKey,
    type Better,
    type Bucket,
} from '@socio/shared/dashboards/blocks';
import {
    recordedDay,
    recordedNotes,
    sampledOn,
    usesDay,
    type FigureReasons,
    type RecordedNotes,
} from '@socio/shared/dashboards/recorded-notes';
import { NUMBER_KINDS } from '@socio/shared/dataset-query/kinds';
import type { SpecColumn, SpecResult, SpecRow } from '@socio/shared/dataset-query/result';
import { numberFormat } from '@socio/shared/locale';

import {
    BlockCard,
    BlockState,
    Mark,
    TruncatedNote,
    useBlockWords,
    useRowsNote,
    useValueWords,
    type BlockStatus,
} from './Block';
import { explainable, ExplainCell, ExplainHead, type ExplainRow } from './ExplainButton';
import { usePartialMark } from './partial-mark';
import { DatedFigure, RecordedLines, useNoteWords } from './Recorded';

export interface TableColumn {
    /** The result's column. */
    column: string;
    label: string;
    /**
     * `value` (the default) formats the column by its kind; `change` shows
     * it against `comparison` as a signed percent; `share` shows each row's
     * part of the column's total as a thin bar and a percent.
     */
    show?: 'value' | 'change' | 'share';
    comparison?: string;
    better?: Better;
}

type TableResult = Pick<SpecResult, 'columns' | 'rows' | 'totals' | 'excluded' | 'truncated' | 'listedOf'> &
    Partial<
        Pick<SpecResult, 'step' | 'limited' | 'totalsRecorded' | 'users' | 'ungrouped' | 'window' | 'windows' | 'today'>
    > &
    FigureReasons;
type LabelColumn = TableColumn & { bucket?: Bucket };
type CellOf = (
    source: TableResult,
    row: Pick<SpecRow, 'values' | 'recorded'>,
    column: TableColumn,
    dated: boolean,
) => ReactNode;

export interface DataTableProps {
    title: string;
    description?: string;
    result?: TableResult;
    /** The row label: a group or time column. */
    label: TableColumn & { bucket?: Bucket };
    columns: TableColumn[];
    /** Opens a row to a nested table ("this month, by category"), loaded when opened. */
    loadDetail?: (row: SpecRow) => Promise<TableResult>;
    /** The detail's own row label (the nested grouping). */
    detailLabel?: TableColumn;
    /** The step of the dates in one of the detail's columns, whatever the table's is (`stepIn` its query). */
    detailBucket?: (column: SpecColumn) => Bucket | undefined;
    /** Which rows are open, by key; kept by the host across refreshes. Uncontrolled without it. */
    expanded?: readonly string[];
    onExpandedChange?: (keys: string[]) => void;
    state?: BlockStatus;
    corner?: ReactNode;
    /** Asks how a row's figures are worked out: a button at the end of each. */
    onExplainRow?: ExplainRow;
    id?: string;
}

/**
 * How a detail's row is named: a date of no known step is that day, never a longer period. Only a date: a text that
 * begins like one ("2026-12-08-001") stays as it is, and so does a time.
 */
const asDetail = (label: LabelColumn, result: Pick<TableResult, 'columns'>): LabelColumn => {
    const column = columnOf(result, label.column);
    const bucket = label.bucket ?? (column?.role === 'time' || column?.kind === 'date' ? 'day' : undefined);
    return bucket ? { ...label, bucket } : label;
};

const NO_NOTES: RecordedNotes = { notes: [], reasons: [], oneDay: false };

type Detail = { status: 'loading' } | { status: 'ready'; result: TableResult } | { status: 'error' };

/**
 * A table block: numbers right-aligned, the first column
 * kept in place while the table scrolls sideways, the database's total
 * row above a dark rule, unverified figures on their own row under it,
 * and rows that open to their detail with a chevron button.
 */
export function DataTable(props: DataTableProps) {
    const { t } = useTranslation(['blocks']);
    const partialMark = usePartialMark();
    const [own, setOwn] = useState<string[]>([]);
    const [details, setDetails] = useState<Record<string, Detail>>({});
    const regionId = useId();
    const words = useBlockWords();
    const values = useValueWords(words);
    const { result, label, columns, loadDetail, onExplainRow } = props;
    const expanded = props.expanded ?? own;
    const kept = ({ column }: TableColumn) => result && columnOf(result, column);
    /** Whether a total can be of the column: not of a region, where a dash would say that it is missing. */
    const adds = (column: TableColumn) => (kept(column)?.role ?? 'measure') === 'measure';
    /** Figures end in line, so that they compare; text and dates start in line. */
    const numeric = (column: TableColumn) =>
        column.show !== 'share' && NUMBER_KINDS.includes(kept(column)?.kind ?? 'number');
    // The latest request for each open row; an answer to an older one is dropped.
    const requests = useRef(new Map<string, number>());
    const counter = useRef(0);
    const load = (row: SpecRow, key: string) => {
        if (!loadDetail) {
            return;
        }
        const request = ++counter.current;
        requests.current.set(key, request);
        const settle = (detail: Detail) => {
            if (requests.current.get(key) === request) {
                setDetails((current) => ({ ...current, [key]: detail }));
            }
        };
        setDetails((current) => ({ ...current, [key]: { status: 'loading' } }));
        loadDetail(row).then(
            (answer) => settle({ status: 'ready', result: answer }),
            () => settle({ status: 'error' }),
        );
    };
    // A new answer (a refresh, other filters) makes every row's detail stale.
    useEffect(() => {
        requests.current.clear();
        setDetails({});
    }, [result]);
    // Rows closed from outside (a host's "collapse all") drop their detail, as a click does.
    const wasOpen = useRef<readonly string[]>(expanded);
    useEffect(() => {
        const closed = wasOpen.current.filter((key) => !expanded.includes(key));
        wasOpen.current = expanded;
        if (closed.length) {
            closed.forEach((key) => requests.current.delete(key));
            setDetails((current) =>
                Object.fromEntries(Object.entries(current).filter(([key]) => !closed.includes(key))),
            );
        }
    }, [expanded]);
    // Open rows load their detail: after a refresh, and the ones the host kept open.
    useEffect(() => {
        for (const row of result?.rows ?? []) {
            const key = tableRowKey(result!, row, label.column);
            if (expanded.includes(key) && !requests.current.has(key)) {
                load(row, key);
            }
        }
        // oxlint-disable-next-line react/exhaustive-deps -- load is this render's; what to load follows the rows and keys.
    }, [result, expanded, label.column]);
    const said = useNoteWords('recorded');
    const rowsNote = useRowsNote(words, result, !!result?.totals);
    if (!words) {
        return null;
    }
    /** What is to be said of the levels' past figures in `source`, whose rows `of` labels. */
    const notesOf = ({ today, ...source }: TableResult, of: LabelColumn, detail = false): RecordedNotes =>
        today === undefined
            ? NO_NOTES
            : recordedNotes(
                  { ...source, today },
                  {
                      columns: columns.flatMap(({ column, label, show, comparison }) => [
                          { column, label, dated: show !== 'change' && show !== 'share' },
                          ...(show === 'change' && comparison ? [{ column: comparison, label, dated: false }] : []),
                      ]),
                      rowName: (row) => rowLabel(source, row, detail ? asDetail(of, source) : of, 'period', values),
                      ...(of.bucket ? { bucket: of.bucket } : {}),
                      ...(of.label && columnOf(source, of.column)?.role === 'group' ? { split: of.label } : {}),
                      // A detail shows its rows alone.
                      ...(detail && source.rows.length ? {} : { total: t('blocks:table.total') }),
                  },
              );
    const { notes: recorded, reasons, oneDay } = result ? notesOf(result, label) : NO_NOTES;
    const state: BlockStatus | undefined =
        props.state ??
        (result && !result.rows.length
            ? { status: 'empty', ...(reasons.length ? { message: reasons.map(said).join(' ') } : {}) }
            : undefined);

    const toggle = (row: SpecRow, key: string) => {
        const open = expanded.includes(key);
        const next = open ? expanded.filter((k) => k !== key) : [...expanded, key];
        setOwn(next);
        props.onExpandedChange?.(next);
        if (open) {
            // Closed, its detail goes: opening it again asks afresh.
            requests.current.delete(key);
            setDetails(({ [key]: _closed, ...rest }) => rest);
        } else if (!requests.current.has(key)) {
            load(row, key);
        }
    };

    /** `dated`: with the day its figure was recorded, where that isn't its period's last. */
    const cell: CellOf = (source, row, column, dated) => {
        const spec = columnOf(source, column.column);
        const value = figure(row.values[column.column]);
        if (column.show === 'change') {
            const moved = change(row.values[column.column], row.values[column.comparison ?? ''], column.better);
            // A percent moves in points ("+10 pts"), as on a tile, not as a percent of a percent.
            const points = spec?.kind === 'percent';
            if (!moved || (points ? moved.points : moved.ratio) === null) {
                return '—';
            }
            return (
                <span className="change-text" data-tone={moved.tone}>
                    {points
                        ? `${moved.difference > 0 ? '+' : moved.difference < 0 ? '−' : ''}${t('blocks:tile.points', {
                              value: Math.abs(moved.points!),
                          })}`
                        : formatRatio(moved.ratio!)}
                </span>
            );
        }
        if (column.show === 'share') {
            const whole = figure(source.totals?.[column.column]);
            if (value === null || !whole) {
                return '—';
            }
            const share = value / whole;
            return (
                <span className="share-bar">
                    <i style={{ width: `${Math.max(2, Math.round(Math.min(1, Math.abs(share)) * 60))}px` }} />
                    {numberFormat({ style: 'percent', maximumFractionDigits: 1, minimumFractionDigits: 1 }).format(
                        share,
                    )}
                </span>
            );
        }
        const day = value !== null && dated ? sampledOn(row.recorded, column.column) : undefined;
        return (
            <DatedFigure
                figure={cellText(source, row.values[column.column], column.column, values)}
                day={day && recordedDay(day, source.today ?? day, 'short')}
                uses={usesDay(row.recorded, column.column)}
            />
        );
    };
    /** A row's name with whatever else places it: "Nov 2026, North". */
    const titleOf = (row: SpecRow) => {
        const others = (result?.columns ?? []).filter(({ name, role }) => role !== 'measure' && name !== label.column);
        return [label, ...others.map(({ name }) => ({ column: name }))]
            .map((one) => rowLabel(result!, row, one, 'period', values))
            .join(', ');
    };

    return (
        <BlockCard
            id={props.id}
            title={props.title}
            description={props.description}
            corner={props.corner}
            state={state}
            footer={rowsNote}
        >
            {result && (
                <div className="block-scroll" role="group" aria-label={props.title} tabIndex={0} id={regionId}>
                    <table className="block-table">
                        <caption className="sr-only">{props.title}</caption>
                        <thead>
                            <tr>
                                <th scope="col">{label.label}</th>
                                {columns.map((column) => (
                                    <th key={column.label} scope="col" data-numeric={numeric(column) || undefined}>
                                        {column.label}
                                    </th>
                                ))}
                                {onExplainRow && <ExplainHead />}
                            </tr>
                        </thead>
                        <tbody>
                            {result.rows.map((row, index) => {
                                const key = tableRowKey(result!, row, label.column);
                                const open = expanded.includes(key);
                                const detail = details[key];
                                const detailId = `${regionId}-d${index}`;
                                const name = rowLabel(result!, row, label, 'period', values);
                                return (
                                    <Fragment key={key || index}>
                                        <tr data-rest={row.other}>
                                            <th scope="row">
                                                <span className="row-label">
                                                    {props.loadDetail && row.other ? (
                                                        // Several values together have no rows of one to open to.
                                                        <span>
                                                            <i className="block-fold-spacer" />
                                                            {name}
                                                        </span>
                                                    ) : props.loadDetail ? (
                                                        <button
                                                            type="button"
                                                            className="block-fold"
                                                            aria-expanded={open}
                                                            aria-controls={open ? detailId : undefined}
                                                            onClick={() => toggle(row, key)}
                                                        >
                                                            <ChevronRight aria-hidden="true" />
                                                            {name}
                                                        </button>
                                                    ) : (
                                                        name
                                                    )}
                                                    {rowPartial(row) && (
                                                        <Mark tone="partial">{partialMark(shortCut(row))}</Mark>
                                                    )}
                                                    {row.unverified && (
                                                        <Mark tone="warning">{t('blocks:mark.unverified')}</Mark>
                                                    )}
                                                </span>
                                            </th>
                                            {columns.map((column) => (
                                                <td key={column.label} data-numeric={numeric(column) || undefined}>
                                                    {cell(result, row, column, !oneDay)}
                                                </td>
                                            ))}
                                            {onExplainRow && (
                                                <ExplainCell
                                                    {...(explainable(row)
                                                        ? {
                                                              label: titleOf(row),
                                                              onOpen: (from) => onExplainRow(row, titleOf(row), from),
                                                          }
                                                        : {})}
                                                />
                                            )}
                                        </tr>
                                        {open && detail && (
                                            <DetailRows
                                                id={detailId}
                                                detail={detail}
                                                columns={columns}
                                                label={props.detailLabel}
                                                bucket={props.detailBucket}
                                                parentLabel={label}
                                                notesOf={notesOf}
                                                cell={cell}
                                                explained={!!onExplainRow}
                                                numeric={numeric}
                                                span={columns.length + (onExplainRow ? 2 : 1)}
                                                onRetry={() => load(row, key)}
                                            />
                                        )}
                                    </Fragment>
                                );
                            })}
                            {result.totals && (
                                <tr data-total>
                                    <th scope="row">{t('blocks:table.total')}</th>
                                    {columns.map((column) => (
                                        <td key={column.label} data-numeric={numeric(column) || undefined}>
                                            {column.show === 'share' || !adds(column)
                                                ? ''
                                                : cell(
                                                      result,
                                                      {
                                                          values: result.totals!,
                                                          ...(result.totalsRecorded
                                                              ? { recorded: result.totalsRecorded }
                                                              : {}),
                                                      },
                                                      column,
                                                      !oneDay,
                                                  )}
                                        </td>
                                    ))}
                                    {onExplainRow && <ExplainCell />}
                                </tr>
                            )}
                            {result.excluded && result.excluded.rows > 0 && (
                                <tr data-excluded>
                                    <th scope="row">{t('blocks:table.excluded')}</th>
                                    {columns.map((column) => {
                                        // A change or a share of figures left out means nothing; the figure itself does.
                                        const value =
                                            column.show === 'change' || column.show === 'share'
                                                ? null
                                                : (result.excluded!.value[column.column] ?? null);
                                        return (
                                            <td key={column.label} data-numeric>
                                                {!adds(column)
                                                    ? ''
                                                    : value === null
                                                      ? '—'
                                                      : formatFigure(value, columnOf(result, column.column))}
                                            </td>
                                        );
                                    })}
                                    {onExplainRow && <ExplainCell />}
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            )}
            <RecordedLines notes={recorded} />
        </BlockCard>
    );
}

function DetailRows({
    id,
    detail,
    columns,
    label,
    bucket,
    parentLabel,
    notesOf,
    cell,
    explained,
    numeric,
    span,
    onRetry,
}: {
    id: string;
    detail: Detail;
    columns: TableColumn[];
    label: TableColumn | undefined;
    bucket: DataTableProps['detailBucket'];
    parentLabel: LabelColumn;
    notesOf: (source: TableResult, of: LabelColumn, detail: true) => RecordedNotes;
    cell: CellOf;
    /** The table's rows have a button at their end; these have none. */
    explained: boolean;
    /** As the table's own columns are aligned. */
    numeric: (column: TableColumn) => boolean;
    span: number;
    onRetry: () => void;
}) {
    const { t } = useTranslation(['blocks']);
    const partialMark = usePartialMark();
    const values = useValueWords(true);
    const said = useNoteWords('recorded');
    // Without a label of its own, the detail is labeled by its first column that isn't a figure.
    const first = detail.status === 'ready' && detail.result.columns.find((column) => column.role !== 'measure')?.name;
    // Nobody gave that one a label: it has the parent's only when it is the parent's column.
    const called: LabelColumn =
        label ?? (first && first !== parentLabel.column ? { ...parentLabel, column: first, label: '' } : parentLabel);
    // The table's step isn't its rows': a week opens to days.
    const { bucket: _parents, ...column } = called;
    const dates = detail.status === 'ready' ? columnOf(detail.result, column.column) : undefined;
    // The query's own, or the one the server chose for it.
    const step = detail.status === 'ready' && dates && stepOf(detail.result, dates.name, bucket?.(dates));
    const named: LabelColumn = step ? { ...column, bucket: step } : column;
    const {
        notes: recorded,
        reasons,
        oneDay,
    } = detail.status === 'ready' ? notesOf(detail.result, named, true) : NO_NOTES;
    if (detail.status !== 'ready' || !detail.result.rows.length) {
        return (
            <tr data-detail data-detail-last id={id}>
                <td colSpan={span}>
                    <BlockState
                        compact
                        state={
                            detail.status === 'loading'
                                ? { status: 'loading' }
                                : detail.status === 'error'
                                  ? { status: 'error', onRetry }
                                  : {
                                        status: 'empty',
                                        ...(reasons.length ? { message: reasons.map(said).join(' ') } : {}),
                                    }
                        }
                    />
                </td>
            </tr>
        );
    }
    const { rows, truncated, listedOf } = detail.result;
    const more = truncated || recorded.length > 0;
    return (
        <>
            {rows.map((row, index) => (
                <tr
                    key={row.key ?? index}
                    id={index === 0 ? id : undefined}
                    data-detail
                    data-detail-last={(!more && index === rows.length - 1) || undefined}
                >
                    <th scope="row">
                        <span className="row-label">
                            {rowLabel(detail.result, row, asDetail(named, detail.result), 'period', values)}
                            {rowPartial(row) && <Mark tone="partial">{partialMark(shortCut(row))}</Mark>}
                            {row.unverified && <Mark tone="warning">{t('blocks:mark.unverified')}</Mark>}
                        </span>
                    </th>
                    {columns.map((column) => (
                        <td key={column.label} data-numeric={numeric(column) || undefined}>
                            {column.show === 'share' ? '' : cell(detail.result, row, column, !oneDay)}
                        </td>
                    ))}
                    {explained && <ExplainCell />}
                </tr>
            ))}
            {more && (
                <tr data-detail data-detail-last>
                    <td colSpan={span}>
                        {truncated && <TruncatedNote shown={rows.length} of={listedOf} />}
                        <RecordedLines notes={recorded} />
                    </td>
                </tr>
            )}
        </>
    );
}
