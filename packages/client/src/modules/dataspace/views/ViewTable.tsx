import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type {
    Cell,
    FieldDisplay,
    ViewFile,
    ViewGroup,
    ViewRow,
    ViewUser,
    WriteCell,
} from '@socio/shared/dataset-views/contract';
import type { ViewField } from '@socio/shared/dataset-views/definition';
import { fieldShowsAs } from '@socio/shared/dataset-views/fallback';
import { cellItems, formatCell, isChecked } from '@socio/shared/dataset-views/format';
import { activeLocale, dateTimeFormat, formatNumber } from '@socio/shared/locale';

import { CellEditor, type EditEnd, type EditorMemory } from './CellEditor';
import { FileChips } from './FileField';
import { editorOf } from './row-writes';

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

/** A cell's id among a view's edits: its row's key and its field. */
export const cellId = (key: string, field: string) => `${key}\n${field}`;

/** What makes a table's cells editable: which fields, the edit itself, and the cells whose edit is out. */
export interface TableEditing {
    canEdit: (field: FieldDisplay) => boolean;
    /** `from`: the value the person saw when the edit began, the compare-and-set's baseline. */
    onEdit: (row: ViewRow, field: FieldDisplay, to: WriteCell, from: Cell) => void;
    /** `cellId`s whose edit is out: shown as sent, not yet saved. */
    pending: ReadonlySet<string>;
    /** Files a cell's editor uploaded: named before the row's answer carries them. */
    onUploaded: (files: Record<string, ViewFile>) => void;
}

/** Whether a field shows as a file field's files. */
const isFileField = (field: FieldDisplay) => {
    const shows = fieldShowsAs(field);
    return shows.known && shows.kind === 'file';
};

/**
 * A file cell opened where its files can't be edited (Enter or F2): its files as links in the
 * Tab order, Escape (or leaving it) closes it.
 */
function FileViewer({
    datasetId,
    ids,
    files,
    label,
    onClose,
}: {
    datasetId: string;
    ids: readonly string[];
    files: Record<string, ViewFile>;
    label: string;
    onClose: (left: boolean) => void;
}) {
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => {
        // Its first link; with none (only files no longer available), the viewer itself.
        (box.current?.querySelector<HTMLElement>('a[href]') ?? box.current)?.focus();
    }, []);
    return (
        <div
            ref={box}
            role="group"
            aria-label={label}
            data-slot="file-viewer"
            tabIndex={-1}
            onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === 'Escape') {
                    event.preventDefault();
                    onClose(false);
                }
            }}
            onBlur={(event) => {
                if (!box.current?.contains(event.relatedTarget as Node | null)) {
                    onClose(true);
                }
            }}
        >
            <FileChips datasetId={datasetId} ids={ids} files={files} />
        </div>
    );
}

/**
 * The rows of a table view (CB-451): a real table, its headers as column
 * headers and each group a row group with its label and count. One cell
 * takes the focus at a time; the arrow keys move it, Home and End go to
 * the row's ends, Ctrl+Home and Ctrl+End to the table's corners, Page Up
 * and Page Down ten rows. With `editing`, Enter, F2 or a double click
 * opens an editable cell (a checkbox's Enter, F2 or Space checks it at
 * once); the editor saves on Enter, Tab and leaving it, and Escape
 * cancels (`CellEditor`).
 */
export function ViewTable({
    datasetId,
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
    editing,
}: {
    /** The dataset the rows are of: its files open through its download route. */
    datasetId: string;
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
    editing?: TableEditing;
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
    // The cell being edited: its place, and its row's key and field (rows read again keep it
    // open; a row shown in two groups opens in the one chosen).
    const [open, setOpen] = useState<string>();
    // By group, row and field, not place: rows read again in another order keep it open.
    const openId = (row: ViewRow, field: string) => `${row.group ?? ''}\n${cellId(row.key, field)}`;
    // What the open editor holds, so a remount (its rows read again) takes it up as it was.
    const memory = useRef<{ id: string; memory: EditorMemory }>(undefined);
    // Where the focus goes once an editor has closed: back to its cell, or the next one.
    const refocus = useRef<[number, number]>(undefined);
    useEffect(() => {
        const to = refocus.current;
        if (to && open === undefined && viewing === undefined) {
            refocus.current = undefined;
            focus(to[0], to[1]);
        }
    });
    // An editor whose row or field is no longer shown (deleted, or moved out of the view) closes,
    // its draft with it: there is no cell left to save it to.
    useEffect(() => {
        if (open !== undefined && !rows.some((row) => fields.some((field) => open === openId(row, field.field)))) {
            memory.current = undefined;
            setOpen(undefined);
        }
        // openId is a pure function of its arguments.
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- rows, fields and open are all it reads
    }, [open, rows, fields]);
    const editable = (field: FieldDisplay | undefined) => !!field && !!editing?.canEdit(field);
    // A file cell that can't be edited here, opened to reach its files' links.
    const [viewing, setViewing] = useState<string>();
    // A file viewer whose row or field is no longer shown closes, as an editor does.
    useEffect(() => {
        if (
            viewing !== undefined &&
            !rows.some((row) => fields.some((field) => viewing === openId(row, field.field)))
        ) {
            setViewing(undefined);
        }
        // openId is a pure function of its arguments.
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- rows, fields and viewing are all it reads
    }, [viewing, rows, fields]);
    /** Opens a cell's editor; a checkbox is checked or unchecked at once instead. */
    const startEdit = (index: number, column: number) => {
        const row = rows[index];
        const field = fields[column];
        if (row && field && !editable(field) && isFileField(field) && open === undefined) {
            if (!cellItems(row.values[field.field] ?? null).length) {
                return false;
            }
            setActive([index, column]);
            setViewing(openId(row, field.field));
            return true;
        }
        // One cell at a time: an editor still open (holding a value it can't read) is put right
        // or canceled first.
        if (!row || !field || !editing || !editable(field) || open !== undefined || viewing !== undefined) {
            return false;
        }
        if (editorOf(field) === 'checkbox') {
            const from = row.values[field.field] ?? null;
            editing.onEdit(row, field, !isChecked(from), from);
            return true;
        }
        setActive([index, column]);
        memory.current = undefined;
        setOpen(openId(row, field.field));
        return true;
    };
    const endEdit = (row: ViewRow, field: FieldDisplay, index: number, column: number, end: EditEnd) => {
        setOpen(undefined);
        memory.current = undefined;
        if (end.to !== undefined) {
            editing?.onEdit(row, field, end.to, end.from ?? null);
        }
        if (end.left) {
            // The person moved elsewhere (a click on another cell or button): the focus stays there.
            return;
        }
        const step = end.move === 'next' ? 1 : end.move === 'previous' ? -1 : 0;
        // Tab past a row's last cell goes on to the next row's first, as in a spreadsheet.
        const flat = index * fields.length + column + step;
        const bounded = Math.max(0, Math.min(rows.length * fields.length - 1, flat));
        refocus.current = [Math.floor(bounded / fields.length), bounded % fields.length];
    };
    const keyDown = (event: KeyboardEvent<HTMLTableSectionElement>) => {
        if (
            (event.key === 'Enter' ||
                event.key === 'F2' ||
                (event.key === ' ' && !!fields[c] && editorOf(fields[c]) === 'checkbox')) &&
            (event.target as HTMLElement).dataset.cell === `${r}:${c}` &&
            startEdit(r, c)
        ) {
            event.preventDefault();
            return;
        }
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
                {runs.map((run, runIndex) => {
                    // Keyed by its group and which run of that group it is, never by where it
                    // starts: rows added above leave its cells (and an editor in one) in place.
                    const nth = runs.slice(0, runIndex).filter((r) => r.group === run.group).length;
                    const info = run.group !== undefined ? groupOf.get(run.group) : undefined;
                    return (
                        <TableBody key={`${run.group ?? ''}|${nth}`} onKeyDown={keyDown}>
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
                                            const id = cellId(row.key, field.field);
                                            const isOpen = open === openId(row, field.field);
                                            const isViewed = viewing === openId(row, field.field);
                                            const file = isFileField(field);
                                            const raw = row.values[field.field];
                                            const pending = editing?.pending.has(id);
                                            return (
                                                <TableCell
                                                    key={field.field}
                                                    data-cell={`${index}:${column}`}
                                                    data-editable={editable(field) || undefined}
                                                    data-pending={pending || undefined}
                                                    tabIndex={
                                                        isOpen || isViewed ? -1 : index === r && column === c ? 0 : -1
                                                    }
                                                    aria-busy={pending || undefined}
                                                    onFocus={() => setActive([index, column])}
                                                    onDoubleClick={() => !isOpen && startEdit(index, column)}
                                                    className={[
                                                        isOpen || isViewed
                                                            ? 'overflow-visible p-1'
                                                            : wrap
                                                              ? 'whitespace-normal break-words'
                                                              : 'max-w-72 truncate',
                                                        NUMERIC.has(field.kind) ? 'text-right tabular-nums' : '',
                                                        pending ? 'text-muted-foreground italic' : '',
                                                        'outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                                                    ].join(' ')}
                                                    title={wrap || isOpen || isViewed ? undefined : value}
                                                >
                                                    {isOpen ? (
                                                        <CellEditor
                                                            memory={
                                                                memory.current?.id === open
                                                                    ? memory.current.memory
                                                                    : undefined
                                                            }
                                                            remember={(kept) =>
                                                                (memory.current = { id: open!, memory: kept })
                                                            }
                                                            field={field}
                                                            value={row.values[field.field]}
                                                            users={users}
                                                            fileContext={
                                                                file && editing
                                                                    ? {
                                                                          datasetId,
                                                                          files,
                                                                          onUploaded: editing.onUploaded,
                                                                      }
                                                                    : undefined
                                                            }
                                                            onEnd={(end) => endEdit(row, field, index, column, end)}
                                                        />
                                                    ) : isViewed ? (
                                                        <FileViewer
                                                            datasetId={datasetId}
                                                            ids={cellItems(raw ?? null).map(String)}
                                                            files={files}
                                                            label={t('dataspace.views:files.of', {
                                                                field: field.label,
                                                            })}
                                                            onClose={(left) => {
                                                                setViewing(undefined);
                                                                if (!left) {
                                                                    refocus.current = [index, column];
                                                                }
                                                            }}
                                                        />
                                                    ) : file && cellItems(raw ?? null).length ? (
                                                        <FileChips
                                                            datasetId={datasetId}
                                                            ids={cellItems(raw ?? null).map(String)}
                                                            files={files}
                                                            linkTabIndex={-1}
                                                        />
                                                    ) : (
                                                        value
                                                    )}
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
