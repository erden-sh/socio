import { useRef, useState, type KeyboardEvent } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { Cell, FieldDisplay, ViewFile, ViewGroup, ViewRow, ViewUser } from '@socio/shared/dataset-views/contract';
import type { ViewField } from '@socio/shared/dataset-views/definition';
import { fieldShowsAs } from '@socio/shared/dataset-views/fallback';
import { formatCell, isChecked } from '@socio/shared/dataset-views/format';
import { activeLocale, dateTimeFormat, formatNumber } from '@socio/shared/locale';

import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';

/** The viewer's zone, for `datetime` cells and the rows read. */
export const viewerTimeZone = () => dateTimeFormat().resolvedOptions().timeZone || 'UTC';

/** A cell as the viewer reads it, through the shared `formatCell`, its fixed words translated. */
export function useCellText(users: Record<string, ViewUser>, files: Record<string, ViewFile>) {
    const { t } = useTranslation(['dataspace.views']);
    // Put in for each value as it is formatted, before a list is joined; text that
    // merely reads like one of them is the person's data and stays as it is.
    const words = {
        unknownOption: t('dataspace.views:cell.unknown-option'),
        unknownPerson: t('dataspace.views:cell.unknown-person'),
        fileNotAvailable: t('dataspace.views:cell.file-not-available'),
    };
    return (value: Cell | undefined, field: FieldDisplay): string => {
        const shows = fieldShowsAs(field);
        if (shows.known && shows.kind === 'checkbox') {
            return isChecked(value) ? t('dataspace.views:cell.yes') : t('dataspace.views:cell.no');
        }
        return formatCell(value ?? null, field, {
            locale: activeLocale(),
            timeZone: viewerTimeZone(),
            users,
            files,
            words,
        });
    };
}

const NUMERIC = new Set(['number', 'currency', 'percent']);

/**
 * The rows of a table view, read-only (CB-451): a real table, its
 * headers as column headers and each group a row group with its label
 * and count. One cell takes the focus at a time; the arrow keys move it,
 * Home and End go to the row's ends, Ctrl+Home and Ctrl+End to the
 * table's corners, Page Up and Page Down ten rows.
 */
export function ViewTable({
    label,
    fields,
    entries,
    rows,
    groups,
    totals,
    totalOps,
    users,
    files,
    busy,
}: {
    label: string;
    /** The visible fields, in view order. */
    fields: readonly FieldDisplay[];
    /** The view's field entries, for their widths and wrap. */
    entries: readonly ViewField[];
    rows: readonly ViewRow[];
    groups?: readonly ViewGroup[];
    totals?: Record<string, Cell>;
    /** Each total's operation: a count reads as a plain number, whatever its field. */
    totalOps?: Record<string, string>;
    users: Record<string, ViewUser>;
    files: Record<string, ViewFile>;
    busy?: boolean;
}) {
    const { t } = useTranslation(['dataspace.views']);
    const text = useCellText(users, files);
    // A sum, average, minimum or maximum reads as its field does; a count (`count`,
    // `filled`, `empty`) as a plain number.
    const totalText = (value: Cell | undefined, field: FieldDisplay) => {
        const op = totalOps?.[field.field];
        const counts = op === 'count' || op === 'filled' || op === 'empty' || !NUMERIC.has(field.kind);
        return counts && typeof value === 'number' ? formatNumber(value) : text(value, field);
    };
    const table = useRef<HTMLTableElement>(null);
    // The cell that takes the Tab stop: [row, column] among the body's rows.
    const [active, setActive] = useState<[number, number]>([0, 0]);
    const entry = new Map(entries.map((e) => [e.field, e]));
    const [r, c] = [
        Math.min(active[0], Math.max(rows.length - 1, 0)),
        Math.min(active[1], Math.max(fields.length - 1, 0)),
    ];
    const groupOf = new Map((groups ?? []).map((g) => [g.key, g]));
    // Runs of rows in one group (one run of them all when there are no groups).
    const runs: Array<{ group: ViewRow['group']; start: number; rows: ViewRow[] }> = [];
    rows.forEach((row, index) => {
        const last = runs.at(-1);
        if (last && (!groups || last.group === row.group)) {
            last.rows.push(row);
        } else {
            runs.push({ group: row.group, start: index, rows: [row] });
        }
    });
    const focus = (row: number, column: number) => {
        const nextRow = Math.max(0, Math.min(rows.length - 1, row));
        const nextColumn = Math.max(0, Math.min(fields.length - 1, column));
        setActive([nextRow, nextColumn]);
        table.current?.querySelector<HTMLElement>(`[data-cell="${nextRow}:${nextColumn}"]`)?.focus();
    };
    const keyDown = (event: KeyboardEvent<HTMLTableSectionElement>) => {
        const moves: Record<string, [number, number] | undefined> = {
            ArrowDown: [r + 1, c],
            ArrowUp: [r - 1, c],
            ArrowRight: [r, c + 1],
            ArrowLeft: [r, c - 1],
            Home: event.ctrlKey ? [0, 0] : [r, 0],
            End: event.ctrlKey ? [rows.length - 1, fields.length - 1] : [r, fields.length - 1],
            PageDown: [r + 10, c],
            PageUp: [r - 10, c],
        };
        const to = moves[event.key];
        if (to) {
            event.preventDefault();
            focus(to[0], to[1]);
        }
    };
    return (
        <div className="overflow-x-auto rounded-md border" data-slot="view-table">
            <Table ref={table} aria-label={label} aria-busy={busy || undefined}>
                <TableHeader>
                    <TableRow>
                        {fields.map((field) => {
                            const width = entry.get(field.field)?.width;
                            return (
                                <TableHead
                                    key={field.field}
                                    scope="col"
                                    style={width ? { width, minWidth: width } : undefined}
                                    className={NUMERIC.has(field.kind) ? 'text-right' : undefined}
                                >
                                    {field.label}
                                </TableHead>
                            );
                        })}
                    </TableRow>
                </TableHeader>
                {!rows.length && (
                    <TableBody onKeyDown={keyDown}>
                        <TableRow>
                            <TableCell colSpan={Math.max(fields.length, 1)} className="text-muted-foreground">
                                {busy ? t('dataspace.views:loading') : t('dataspace.views:no-rows')}
                            </TableCell>
                        </TableRow>
                    </TableBody>
                )}
                {/* Each group its own row group, its label scoping only its rows; the cells
                    are numbered across them all, so the keys move from one group to the next. */}
                {runs.map((run) => {
                    const info = run.group !== undefined ? groupOf.get(run.group) : undefined;
                    return (
                        <TableBody key={`${run.group ?? ''}|${run.start}`} onKeyDown={keyDown}>
                            {groups && (
                                <TableRow data-slot="view-group" className="bg-muted/50 hover:bg-muted/50">
                                    <TableHead scope="rowgroup" colSpan={fields.length} className="font-medium">
                                        {info?.label ?? run.group ?? t('dataspace.views:no-value')}{' '}
                                        <span className="font-normal text-muted-foreground">
                                            {t('dataspace.views:group-count', { count: info?.count ?? 0 })}
                                        </span>
                                    </TableHead>
                                </TableRow>
                            )}
                            {run.rows.map((row, offset) => {
                                const index = run.start + offset;
                                return (
                                    <TableRow key={`${row.group ?? ''}|${row.key}`} data-key={row.key}>
                                        {fields.map((field, column) => {
                                            const value = text(row.values[field.field], field);
                                            const wrap = entry.get(field.field)?.wrap;
                                            return (
                                                <TableCell
                                                    key={field.field}
                                                    data-cell={`${index}:${column}`}
                                                    tabIndex={index === r && column === c ? 0 : -1}
                                                    onFocus={() => setActive([index, column])}
                                                    className={[
                                                        wrap ? 'whitespace-normal break-words' : 'max-w-72 truncate',
                                                        NUMERIC.has(field.kind) ? 'text-right tabular-nums' : '',
                                                        'outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                                                    ].join(' ')}
                                                    title={wrap ? undefined : value}
                                                >
                                                    {value}
                                                </TableCell>
                                            );
                                        })}
                                    </TableRow>
                                );
                            })}
                        </TableBody>
                    );
                })}
                {totals && (
                    <TableFooter>
                        <TableRow>
                            {fields.map((field, column) => (
                                <TableCell
                                    key={field.field}
                                    className={NUMERIC.has(field.kind) ? 'text-right tabular-nums' : undefined}
                                >
                                    {column === 0 && <span className="sr-only">{t('dataspace.views:totals')} </span>}
                                    {field.field in totals ? totalText(totals[field.field], field) : ''}
                                </TableCell>
                            ))}
                        </TableRow>
                    </TableFooter>
                )}
            </Table>
        </div>
    );
}
