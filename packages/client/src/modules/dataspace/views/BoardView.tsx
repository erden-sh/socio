import { ChevronsLeftRight, MoveRight } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { FieldDisplay, ViewGroup, ViewRow, ViewUser } from '@socio/shared/dataset-views/contract';
import { cellNumber } from '@socio/shared/dataset-views/format';
import { formatNumber } from '@socio/shared/locale';

import { boardColumnKey, boardColumnValue, columnId } from './layouts';
import { EntryFields, entryProps, pendingRow, useEntryTitle, type LayoutRows } from './RowParts';
import { cellId, useCellText } from './ViewTable';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

/** A board column's name as people read it: the option, the person, checked or not, or "No <field>". */
export function useColumnLabel(users: Record<string, ViewUser>) {
    const { t } = useTranslation(['dataspace.views']);
    return (field: FieldDisplay, key: string | boolean | null, fallback?: string) => {
        if (key === null) {
            return t('dataspace.views:board.no-value', { field: field.label });
        }
        if (field.kind === 'checkbox') {
            return key === true || key === 'true'
                ? t('dataspace.views:board.checked')
                : t('dataspace.views:board.unchecked');
        }
        if (field.kind === 'person') {
            return users[String(key)]?.name ?? fallback ?? t('dataspace.views:cell.unknown-person');
        }
        return (
            field.settings.options?.find((o) => o.id === key)?.label ??
            fallback ??
            t('dataspace.views:cell.unknown-option')
        );
    };
}

/** Series colors for the columns' accents, the chart palette's four in turn. */
const accent = (index: number) => `var(--chart-${(index % 4) + 1})`;

/**
 * A board view (CB-451, step 10): a column per value of the group field, in
 * the view's order, each with its count, its sum and its own pages (`group`).
 * Folded columns (hidden by the view, or past the first page's limit) show
 * their name and count and open on demand. A card moves by dragging it, or by
 * its "Move to" menu from the keyboard; either is the cell edit of the group
 * field, so it is shown at once and answered, beaten or refused as a cell edit.
 */
export function BoardView({
    label,
    groupField,
    groups,
    columnNext,
    sumField,
    read,
    loading,
    onLoadColumn,
    ...props
}: LayoutRows & {
    label: string;
    groupField: FieldDisplay;
    groups: readonly ViewGroup[];
    /** Each column's next cursor, by `columnId`. */
    columnNext: Record<string, string | null>;
    /** The field summed per column, when the view sums one. */
    sumField?: FieldDisplay;
    /** Each row's values as the server read them, with the sums (edits still out not laid over). */
    read: Record<string, ViewRow['values']>;
    loading: boolean;
    onLoadColumn: (key: string | null, cursor?: string) => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    const title = useEntryTitle(props.users, props.files);
    const text = useCellText(props.users, props.files);
    const columnLabel = useColumnLabel(props.users);
    const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
    const [dragging, setDragging] = useState<string>();
    const [over, setOver] = useState<string | null>();
    const [said, setSaid] = useState('');
    const board = useRef<HTMLDivElement>(null);
    // A card moved from the keyboard keeps the focus in its new column.
    const refocus = useRef<string>(undefined);
    useEffect(() => {
        const key = refocus.current;
        if (!key) {
            return;
        }
        const card = board.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"] [data-part="open"]`);
        // Taken back whenever the card is drawn again and the focus fell to the page (its
        // column read again after the save), never from where the person put it since.
        const active = document.activeElement;
        if (card && (!active || active === document.body || active === card)) {
            card.focus();
        }
        // Kept until the move is answered, the board's reads are in and the card has the focus,
        // or the person has put it elsewhere: a conflict's dialog closing gives it back to the card.
        const elsewhere = !!active && active !== document.body && active !== card && !active.closest('[role="dialog"]');
        if (
            card &&
            !loading &&
            !props.editing?.pending.has(cellId(key, groupField.field)) &&
            (document.activeElement === card || elsewhere)
        ) {
            refocus.current = undefined;
        }
    });
    // An opened folded column the board's first page left without its cards (it was read
    // again, after a move, say) reads its first page again, one column at a time, once per read.
    const reloaded = useRef(new Map<string, readonly ViewGroup[]>());
    useEffect(() => {
        if (loading) {
            return;
        }
        const missing = groups.find(
            (g) =>
                g.folded &&
                unfolded.has(columnId(g.key)) &&
                g.count > 0 &&
                reloaded.current.get(columnId(g.key)) !== groups &&
                !props.rows.some((row) => boardColumnKey(groupField, row.values[groupField.field]) === g.key),
        );
        if (missing) {
            reloaded.current.set(columnId(missing.key), groups);
            onLoadColumn(missing.key, columnNext[columnId(missing.key)] ?? undefined);
        }
    });
    const canMove = !!props.editing?.canEdit(groupField);
    const at = (row: ViewRow) => boardColumnKey(groupField, row.values[groupField.field]);
    // Each loaded card's summed value as the server read it, with the sums: an edit of the value,
    // or a move, changes the totals by what it changed.
    const amount = (values: ViewRow['values'] | undefined) =>
        sumField && values ? (cellNumber(values[sumField.field]) ?? 0) : 0;
    const name = (g: ViewGroup) => columnLabel(groupField, g.key, g.label);
    const move = (row: ViewRow, to: ViewGroup, fromKeyboard: boolean) => {
        const from = row.values[groupField.field] ?? null;
        if (!props.editing || at(row) === to.key) {
            return;
        }
        props.editing.onEdit(row, groupField, boardColumnValue(groupField, to.key), from);
        setSaid(t('dataspace.views:board.moved', { card: title(row, props.title), column: name(to) }));
        // A folded column opens to take the card, so it stays in sight.
        setUnfolded((before) => (before.has(columnId(to.key)) ? before : new Set(before).add(columnId(to.key))));
        if (fromKeyboard) {
            refocus.current = row.key;
        }
    };
    // A card shows once, in the column its value now names (moved ones at once).
    const seen = new Set<string>();
    const cards = props.rows.filter((row) => !seen.has(row.key) && !!seen.add(row.key));
    // A card moved since the board was read (by the person, or put back where the server has it
    // after a conflict) opens the folded column it is in, so it never leaves the board.
    const hiddenMove = cards.find((row) => {
        const now = at(row);
        return (
            row.group !== undefined &&
            row.group !== now &&
            !unfolded.has(columnId(now)) &&
            !!groups.find((g) => g.key === now)?.folded
        );
    });
    // A card whose value names a column the board wasn't read with (a person first assigned
    // since, by a write or a conflict's answer) gets that column, after the others.
    const columns = [...groups];
    for (const row of cards) {
        const key = at(row);
        if (!columns.some((g) => g.key === key)) {
            columns.push({ key, label: '', count: 0, next: null, folded: false });
        }
    }
    const hiddenColumn = hiddenMove ? columnId(at(hiddenMove)) : undefined;
    useEffect(() => {
        if (hiddenColumn) {
            setUnfolded((before) => (before.has(hiddenColumn) ? before : new Set(before).add(hiddenColumn)));
        }
    }, [hiddenColumn]);
    const drop = (event: DragEvent, to: ViewGroup) => {
        event.preventDefault();
        setOver(undefined);
        const row = cards.find((r) => r.key === event.dataTransfer.getData('text/plain'));
        if (row) {
            move(row, to, false);
        }
    };
    return (
        <div
            ref={board}
            role="region"
            aria-label={label}
            aria-busy={props.busy || undefined}
            className="flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2"
            data-slot="view-board"
        >
            {columns.map((g, index) => {
                const id = columnId(g.key);
                const inColumn = cards.filter((row) => at(row) === g.key);
                // The count and sum read, with what changed since: a card moved in or out (until the
                // board is read again, a card keeps the column it was read in as its `group`), or a
                // card's summed value edited.
                const movedIn = inColumn.filter((row) => row.group !== g.key);
                const movedOut = cards.filter((row) => row.group === g.key && at(row) !== g.key);
                const count = g.count + movedIn.length - movedOut.length;
                const changed = cards.reduce(
                    (delta, row) =>
                        delta +
                        (at(row) === g.key ? amount(row.values) : 0) -
                        (row.group === g.key ? amount(read[row.key] ?? row.values) : 0),
                    0,
                );
                const summed = sumField ? g.totals?.[sumField.field] : undefined;
                const total =
                    sumField && g.totals && sumField.field in g.totals
                        ? changed !== 0
                            ? (typeof summed === 'number' ? summed : 0) + changed
                            : summed
                        : undefined;
                const next = columnNext[id] ?? null;
                const heading = `board-column-${index}`;
                if (g.folded && !unfolded.has(id)) {
                    return (
                        <section
                            key={id}
                            aria-label={name(g)}
                            data-column={id}
                            data-folded
                            className="flex w-12 shrink-0 snap-start flex-col items-center gap-2 rounded-md border border-t-4 bg-muted/30 py-2"
                            style={{ borderTopColor: accent(index) }}
                        >
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label={t('dataspace.views:board.unfold', { column: name(g), count })}
                                // Its cards are read by the effect above.
                                onClick={() => setUnfolded((before) => new Set(before).add(id))}
                            >
                                <ChevronsLeftRight />
                            </Button>
                            <span className="text-xs text-muted-foreground tabular-nums">{formatNumber(count)}</span>
                            <span className="text-xs [writing-mode:vertical-rl]">{name(g)}</span>
                        </section>
                    );
                }
                return (
                    <section
                        key={id}
                        aria-labelledby={heading}
                        data-column={id}
                        className={cn(
                            'flex w-[85vw] max-w-80 shrink-0 snap-start flex-col gap-2 rounded-md border border-t-4 bg-muted/30 p-2 sm:w-72',
                            over === g.key && dragging && 'ring-2 ring-ring',
                        )}
                        style={{ borderTopColor: accent(index) }}
                        onDragOver={(event) => {
                            if (dragging) {
                                event.preventDefault();
                                setOver(g.key);
                            }
                        }}
                        onDragLeave={() => setOver(undefined)}
                        onDrop={(event) => drop(event, g)}
                    >
                        <header className="flex items-baseline gap-2 px-1">
                            <h3 id={heading} className="min-w-0 flex-1 truncate text-sm font-medium">
                                {name(g)}
                                <span className="ms-1 font-normal text-muted-foreground tabular-nums">
                                    <span className="sr-only">, </span>
                                    {t('dataspace.views:group-count', { count })}
                                </span>
                            </h3>
                            {sumField && total !== undefined && (
                                <span className="text-xs text-muted-foreground tabular-nums" data-part="column-total">
                                    <span className="sr-only">
                                        {t('dataspace.views:board.sum', { field: sumField.label })}{' '}
                                    </span>
                                    {text(total, sumField) || formatNumber(0)}
                                </span>
                            )}
                        </header>
                        <ul className="grid gap-2" aria-labelledby={heading}>
                            {inColumn.map((row) => {
                                const cardTitle = title(row, props.title);
                                return (
                                    <li
                                        key={row.key}
                                        data-key={row.key}
                                        draggable={canMove}
                                        onDragStart={(event) => {
                                            event.dataTransfer.setData('text/plain', row.key);
                                            event.dataTransfer.effectAllowed = 'move';
                                            setDragging(row.key);
                                        }}
                                        onDragEnd={() => setDragging(undefined)}
                                        className={cn(
                                            'flex items-start gap-1 rounded-md border bg-card p-2 shadow-xs',
                                            pendingRow(row, props) && 'italic opacity-80',
                                            canMove && 'cursor-grab',
                                            dragging === row.key && 'opacity-50',
                                        )}
                                    >
                                        <button
                                            type="button"
                                            data-slot="board-card"
                                            data-part="open"
                                            className="grid min-w-0 flex-1 gap-1 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                            onClick={() => props.onOpen(row)}
                                        >
                                            <span className="truncate text-sm font-medium">{cardTitle}</span>
                                            <EntryFields row={row} {...entryProps(props)} />
                                        </button>
                                        {canMove && (
                                            <Popover>
                                                <PopoverTrigger asChild>
                                                    <Button
                                                        type="button"
                                                        variant="ghost"
                                                        size="icon"
                                                        data-part="move-to"
                                                        aria-label={t('dataspace.views:board.move', {
                                                            card: cardTitle,
                                                        })}
                                                    >
                                                        <MoveRight />
                                                    </Button>
                                                </PopoverTrigger>
                                                <PopoverContent align="end" className="grid w-56 gap-1 p-1">
                                                    <p className="px-2 py-1 text-xs text-muted-foreground">
                                                        {t('dataspace.views:board.move-to')}
                                                    </p>
                                                    {columns
                                                        .filter((to) => to.key !== g.key)
                                                        .map((to) => (
                                                            <Button
                                                                key={columnId(to.key)}
                                                                type="button"
                                                                variant="ghost"
                                                                size="sm"
                                                                className="justify-start"
                                                                data-move-to={columnId(to.key)}
                                                                onClick={() => move(row, to, true)}
                                                            >
                                                                {name(to)}
                                                            </Button>
                                                        ))}
                                                </PopoverContent>
                                            </Popover>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                        {!inColumn.length && (
                            <p className="px-1 text-xs text-muted-foreground">{t('dataspace.views:board.empty')}</p>
                        )}
                        {next && (
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={loading}
                                onClick={() => onLoadColumn(g.key, next)}
                            >
                                {t('dataspace.views:load-more')}
                            </Button>
                        )}
                    </section>
                );
            })}
            <p className="sr-only" aria-live="polite" data-slot="board-status">
                {said}
            </p>
        </div>
    );
}
