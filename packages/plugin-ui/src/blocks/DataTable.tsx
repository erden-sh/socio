import { ChevronRight } from 'lucide-react';
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { useTranslation } from '@socio/i18n/react';
import {
    bucketLabel,
    change,
    columnOf,
    figure,
    formatFigure,
    formatRatio,
    rowPartial,
    tableRowKey,
    type Better,
    type Bucket,
} from '@socio/shared/dashboards/blocks';
import type { SpecResult, SpecRow } from '@socio/shared/dataset-query/result';
import { numberFormat } from '@socio/shared/locale';

import { BlockCard, BlockState, Mark, TruncatedNote, useBlockWords, type BlockStatus } from './Block';
import { explainable, ExplainCell, ExplainHead, type ExplainRow } from './ExplainButton';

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

type TableResult = Pick<SpecResult, 'columns' | 'rows' | 'totals' | 'excluded' | 'truncated'>;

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
    /** Which rows are open, by key; kept by the host across refreshes. Uncontrolled without it. */
    expanded?: readonly string[];
    onExpandedChange?: (keys: string[]) => void;
    state?: BlockStatus;
    corner?: ReactNode;
    /** Asks how a row's figures are worked out: a button at the end of each. */
    onExplainRow?: ExplainRow;
    id?: string;
}

type Detail = { status: 'loading' } | { status: 'ready'; result: TableResult } | { status: 'error' };

/**
 * A table block: numbers right-aligned, the first column
 * kept in place while the table scrolls sideways, the database's total
 * row above a dark rule, unverified figures on their own row under it,
 * and rows that open to their detail with a chevron button.
 */
export function DataTable(props: DataTableProps) {
    const { t } = useTranslation(['blocks']);
    const [own, setOwn] = useState<string[]>([]);
    const [details, setDetails] = useState<Record<string, Detail>>({});
    const regionId = useId();
    const words = useBlockWords();
    const { result, label, columns, loadDetail, onExplainRow } = props;
    const expanded = props.expanded ?? own;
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
    if (!words) {
        return null;
    }
    const state: BlockStatus | undefined =
        props.state ?? (result && !result.rows.length ? { status: 'empty' } : undefined);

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

    const cell = (source: TableResult, row: Pick<SpecRow, 'values'>, column: TableColumn): ReactNode => {
        const spec = columnOf(source, column.column);
        const value = figure(row.values[column.column]);
        if (column.show === 'change') {
            const moved = change(value, figure(row.values[column.comparison ?? '']), column.better);
            // A percent moves in points ("+10 pts"), as on a tile, not as a percent of a percent.
            const points = spec?.kind === 'percent';
            if (!moved || (!points && moved.ratio === null)) {
                return '—';
            }
            return (
                <span className="change-text" data-tone={moved.tone}>
                    {points
                        ? `${moved.difference > 0 ? '+' : moved.difference < 0 ? '−' : ''}${t('blocks:tile.points', {
                              value: Math.abs(moved.difference) * 100,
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
        const raw = row.values[column.column];
        return value !== null ? formatFigure(value, spec) : raw === null || raw === undefined ? '—' : String(raw);
    };
    const labelOf = (row: SpecRow, column: TableColumn & { bucket?: Bucket }) =>
        bucketLabel(row.values[column.column] ?? null, column.bucket, 'full');
    /** A row's name with whatever else places it: "Nov 2026, North". */
    const titleOf = (row: SpecRow) => {
        const others = (result?.columns ?? []).filter(({ name, role }) => role !== 'measure' && name !== label.column);
        const names = others.map(({ name }) => bucketLabel(row.values[name] ?? null, undefined, 'full'));
        return [labelOf(row, label), ...names].join(', ');
    };

    return (
        <BlockCard
            id={props.id}
            title={props.title}
            description={props.description}
            corner={props.corner}
            state={state}
            footer={result?.truncated ? <TruncatedNote shown={result.rows.length} /> : undefined}
        >
            {result && (
                <div className="block-scroll" role="group" aria-label={props.title} tabIndex={0} id={regionId}>
                    <table className="block-table">
                        <caption className="sr-only">{props.title}</caption>
                        <thead>
                            <tr>
                                <th scope="col">{label.label}</th>
                                {columns.map((column) => (
                                    <th
                                        key={column.label}
                                        scope="col"
                                        data-numeric={column.show !== 'share' || undefined}
                                    >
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
                                const name = labelOf(row, label);
                                return (
                                    <Fragment key={key || index}>
                                        <tr>
                                            <th scope="row">
                                                <span className="row-label">
                                                    {props.loadDetail ? (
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
                                                        <Mark tone="partial">{t('blocks:mark.partial')}</Mark>
                                                    )}
                                                    {row.unverified && (
                                                        <Mark tone="warning">{t('blocks:mark.unverified')}</Mark>
                                                    )}
                                                </span>
                                            </th>
                                            {columns.map((column) => (
                                                <td
                                                    key={column.label}
                                                    data-numeric={column.show !== 'share' || undefined}
                                                >
                                                    {cell(result, row, column)}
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
                                                parentLabel={label}
                                                cell={cell}
                                                explained={!!onExplainRow}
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
                                        <td key={column.label} data-numeric={column.show !== 'share' || undefined}>
                                            {column.show === 'share'
                                                ? ''
                                                : cell(result, { values: result.totals! }, column)}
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
                                                {value === null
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
        </BlockCard>
    );
}

function DetailRows({
    id,
    detail,
    columns,
    label,
    parentLabel,
    cell,
    explained,
    span,
    onRetry,
}: {
    id: string;
    detail: Detail;
    columns: TableColumn[];
    label: (TableColumn & { bucket?: Bucket }) | undefined;
    parentLabel: TableColumn & { bucket?: Bucket };
    cell: (source: TableResult, row: Pick<SpecRow, 'values'>, column: TableColumn) => ReactNode;
    /** The table's rows have a button at their end; these have none. */
    explained: boolean;
    span: number;
    onRetry: () => void;
}) {
    const { t } = useTranslation(['blocks']);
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
                                  : { status: 'empty' }
                        }
                    />
                </td>
            </tr>
        );
    }
    const { rows, truncated } = detail.result;
    // Without a label of its own, the detail is labeled by its first column that isn't a figure.
    const named: TableColumn & { bucket?: Bucket } = label ?? {
        ...parentLabel,
        column: detail.result.columns.find((column) => column.role !== 'measure')?.name ?? parentLabel.column,
    };
    return (
        <>
            {rows.map((row, index) => (
                <tr
                    key={row.key ?? index}
                    id={index === 0 ? id : undefined}
                    data-detail
                    data-detail-last={(!truncated && index === rows.length - 1) || undefined}
                >
                    <th scope="row">
                        <span className="row-label">
                            {bucketLabel(row.values[named.column] ?? null, named.bucket, 'full')}
                            {rowPartial(row) && <Mark tone="partial">{t('blocks:mark.partial')}</Mark>}
                            {row.unverified && <Mark tone="warning">{t('blocks:mark.unverified')}</Mark>}
                        </span>
                    </th>
                    {columns.map((column) => (
                        <td key={column.label} data-numeric={column.show !== 'share' || undefined}>
                            {column.show === 'share' ? '' : cell(detail.result, row, column)}
                        </td>
                    ))}
                    {explained && <ExplainCell />}
                </tr>
            ))}
            {truncated && (
                <tr data-detail data-detail-last>
                    <td colSpan={span}>
                        <TruncatedNote shown={rows.length} />
                    </td>
                </tr>
            )}
        </>
    );
}
