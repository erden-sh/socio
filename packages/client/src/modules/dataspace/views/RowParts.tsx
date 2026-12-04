import { useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { Cell, FieldDisplay, ViewFile, ViewRow, ViewUser } from '@socio/shared/dataset-views/contract';
import { fieldShowsAs } from '@socio/shared/dataset-views/fallback';
import { cellItems, isChecked } from '@socio/shared/dataset-views/format';

import { CellEditor } from './CellEditor';
import { FileChips } from './FileField';
import { editorOf } from './row-writes';
import { cellId, useCellText, type TableEditing } from './ViewTable';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

/** What every layout but the table draws its rows from. */
export interface LayoutRows {
    /** The visible fields, in view order. */
    fields: readonly FieldDisplay[];
    /** The fields a small screen shows first (`compact`). */
    compact: readonly string[];
    /** The field an entry is titled by (`resolveTitleField`); null for none. */
    titleField: string | null;
    /**
     * The title field's metadata: from every field of the table, since a hidden
     * field (the key, say) may title the entries too.
     */
    title?: FieldDisplay;
    rows: readonly ViewRow[];
    users: Record<string, ViewUser>;
    files: Record<string, ViewFile>;
    busy?: boolean;
    /** Undefined: the rows are read-only here. */
    editing?: TableEditing;
    /** Opens a row: every visible field, editable ones in place. */
    onOpen: (row: ViewRow) => void;
}

/** What `EntryFields` reads of a layout's rows. */
export const entryProps = (props: LayoutRows) => ({
    fields: props.fields,
    compact: props.compact,
    titleField: props.titleField,
    users: props.users,
    files: props.files,
    pending: props.editing?.pending,
});

/** A row with an edit still out reads muted, as a table cell does. */
export const pendingRow = (row: ViewRow, rows: Pick<LayoutRows, 'editing'>) =>
    [...(rows.editing?.pending ?? [])].some((id) => id.startsWith(`${row.key}\n`));

/**
 * A row's fields as an entry shows them, the title apart: the priority fields
 * first, then the other visible fields, which a small screen leaves to the row's
 * detail (every one is a tap away there).
 */
export function entryFields(fields: readonly FieldDisplay[], compact: readonly string[], titleField: string | null) {
    const rest = fields.filter((f) => f.field !== titleField);
    const first = compact.flatMap((name) => rest.filter((f) => f.field === name));
    return [
        ...first.map((field) => ({ field, compact: true })),
        ...rest.filter((f) => !compact.includes(f.field)).map((field) => ({ field, compact: false })),
    ];
}

/** The title of an entry: its title field as read, else a placeholder. */
export function useEntryTitle(users: Record<string, ViewUser>, files: Record<string, ViewFile>) {
    const { t } = useTranslation(['dataspace.views']);
    const text = useCellText(users, files);
    return (row: ViewRow, field: FieldDisplay | undefined) => {
        const value = field ? text(row.values[field.field], field) : '';
        return value || t('dataspace.views:untitled');
    };
}

/** An entry's fields, label and value, as a small description list. */
export function EntryFields({
    row,
    fields,
    compact,
    titleField,
    users,
    files,
    pending,
    className,
}: {
    row: ViewRow;
    fields: readonly FieldDisplay[];
    compact: readonly string[];
    titleField: string | null;
    users: Record<string, ViewUser>;
    files: Record<string, ViewFile>;
    pending?: ReadonlySet<string>;
    className?: string;
}) {
    const text = useCellText(users, files);
    return (
        <dl className={cn('flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground', className)}>
            {entryFields(fields, compact, titleField).map(({ field, compact: first }) => {
                const value = text(row.values[field.field], field);
                if (!value) {
                    return null;
                }
                return (
                    <div
                        key={field.field}
                        className={cn('flex min-w-0 gap-1', !first && 'hidden sm:flex')}
                        data-compact={first || undefined}
                        data-pending={pending?.has(cellId(row.key, field.field)) || undefined}
                    >
                        <dt className="sr-only sm:not-sr-only">{field.label}:</dt>
                        <dd className="truncate text-foreground">{value}</dd>
                    </div>
                );
            })}
        </dl>
    );
}

/**
 * A row opened from a list, card or calendar entry: every visible field with its
 * value, and, where the person may edit it, the same in-place editor a table
 * cell opens (the same compare-and-set, conflict and refusal handling).
 */
export function RowDetail({
    datasetId,
    row,
    title,
    fields,
    users,
    files,
    editing,
    onClose,
}: {
    /** The dataset the row is of: its files open, and upload, there. */
    datasetId: string;
    row: ViewRow | undefined;
    title: string;
    fields: readonly FieldDisplay[];
    users: Record<string, ViewUser>;
    files: Record<string, ViewFile>;
    editing?: TableEditing;
    onClose: () => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    const text = useCellText(users, files);
    const [open, setOpen] = useState<string>();
    const edit = (field: FieldDisplay, from: Cell | undefined) => {
        if (!row || !editing) {
            return;
        }
        if (editorOf(field) === 'checkbox') {
            editing.onEdit(row, field, !isChecked(from), from ?? null);
            return;
        }
        setOpen(field.field);
    };
    return (
        <Dialog
            open={!!row}
            onOpenChange={(next) => {
                if (!next) {
                    setOpen(undefined);
                    onClose();
                }
            }}
        >
            <DialogContent
                data-slot="row-detail"
                className="max-h-[90vh] overflow-y-auto"
                onEscapeKeyDown={(event) => {
                    // Escape in a person picker with its list open closes the list, not the row.
                    const target = event.target instanceof Element ? event.target : null;
                    if (
                        target?.getAttribute('role') === 'combobox' &&
                        target.getAttribute('aria-expanded') === 'true'
                    ) {
                        event.preventDefault();
                    }
                }}
            >
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription className="sr-only">{t('dataspace.views:row.description')}</DialogDescription>
                </DialogHeader>
                {row && (
                    <dl className="grid gap-3 text-sm sm:grid-cols-[minmax(8rem,auto)_1fr]">
                        {fields.map((field) => {
                            const value = row.values[field.field];
                            const canEdit = !!editing?.canEdit(field);
                            const pending = editing?.pending.has(cellId(row.key, field.field));
                            const shows = fieldShowsAs(field);
                            const isFile = shows.known && shows.kind === 'file';
                            const fileIds = isFile ? cellItems(value ?? null).map(String) : [];
                            return (
                                <div key={field.field} className="contents" data-field={field.field}>
                                    <dt className="font-medium text-muted-foreground">{field.label}</dt>
                                    <dd
                                        className={cn('min-w-0 break-words', pending && 'text-muted-foreground italic')}
                                        aria-busy={pending || undefined}
                                    >
                                        {open === field.field ? (
                                            <CellEditor
                                                field={field}
                                                value={value}
                                                users={users}
                                                fileContext={
                                                    isFile && editing
                                                        ? { datasetId, files, onUploaded: editing.onUploaded }
                                                        : undefined
                                                }
                                                onEnd={(end) => {
                                                    setOpen(undefined);
                                                    if (end.to !== undefined) {
                                                        editing?.onEdit(row, field, end.to, end.from ?? null);
                                                    }
                                                }}
                                            />
                                        ) : (
                                            <span className="flex items-start gap-2">
                                                <span className="min-w-0 flex-1">
                                                    {fileIds.length ? (
                                                        <FileChips datasetId={datasetId} ids={fileIds} files={files} />
                                                    ) : (
                                                        text(value, field) || '—'
                                                    )}
                                                </span>
                                                {canEdit && open === undefined && (
                                                    <Button
                                                        type="button"
                                                        variant="ghost"
                                                        size="sm"
                                                        data-part="edit-field"
                                                        aria-label={t('dataspace.views:row.edit', {
                                                            field: field.label,
                                                        })}
                                                        onClick={() => edit(field, value)}
                                                    >
                                                        {t('dataspace.views:row.edit-short')}
                                                    </Button>
                                                )}
                                            </span>
                                        )}
                                    </dd>
                                </div>
                            );
                        })}
                    </dl>
                )}
            </DialogContent>
        </Dialog>
    );
}
