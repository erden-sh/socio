import { ImageOff } from 'lucide-react';

import { useTranslation } from '@socio/i18n/react';
import { cellItems } from '@socio/shared/dataset-views/format';

import { EntryFields, entryProps, pendingRow, useEntryTitle, type LayoutRows } from './RowParts';

import { cn } from '@/lib/utils';

/**
 * A list view (CB-451, step 10): one compact entry per row, its title and its
 * fields with the priority fields first (a small screen shows those only).
 * Activating an entry opens the row.
 */
export function ListView({ label, ...props }: LayoutRows & { label: string }) {
    const { t } = useTranslation(['dataspace.views']);
    const title = useEntryTitle(props.users, props.files);
    if (!props.rows.length) {
        return (
            <p className="rounded-md border p-3 text-sm text-muted-foreground" data-slot="view-list">
                {props.busy ? t('dataspace.views:loading') : t('dataspace.views:no-rows')}
            </p>
        );
    }
    return (
        <ul
            className="divide-y rounded-md border"
            data-slot="view-list"
            aria-label={label}
            aria-busy={props.busy || undefined}
        >
            {props.rows.map((row) => (
                <li key={`${row.group ?? ''}|${row.key}`} data-key={row.key}>
                    <button
                        type="button"
                        data-slot="list-entry"
                        className={cn(
                            'grid w-full gap-0.5 px-3 py-2 text-left outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                            pendingRow(row, props) && 'italic',
                        )}
                        onClick={() => props.onOpen(row)}
                    >
                        <span className="truncate text-sm font-medium">
                            {title(row, props.fields, props.titleField)}
                        </span>
                        <EntryFields row={row} {...entryProps(props)} />
                    </button>
                </li>
            ))}
        </ul>
    );
}

/**
 * A gallery view (CB-451, step 10): a card per row with its cover, a file
 * field's first image read through the dataset's own file route (never an
 * address stored in the data), its title and its fields.
 */
export function GalleryView({
    label,
    cover,
    fileUrl,
    ...props
}: LayoutRows & {
    label: string;
    /** The cover's file field, when the view has one. */
    cover?: string;
    fileUrl: (id: string, thumb: boolean) => string;
}) {
    const { t } = useTranslation(['dataspace.views']);
    const title = useEntryTitle(props.users, props.files);
    if (!props.rows.length) {
        return (
            <p className="rounded-md border p-3 text-sm text-muted-foreground" data-slot="view-gallery">
                {props.busy ? t('dataspace.views:loading') : t('dataspace.views:no-rows')}
            </p>
        );
    }
    return (
        <ul
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
            data-slot="view-gallery"
            aria-label={label}
            aria-busy={props.busy || undefined}
        >
            {props.rows.map((row) => {
                // The field's first image: a document before it doesn't hide it.
                const id = cover
                    ? cellItems(row.values[cover]).find(
                          (v) => typeof v === 'string' && !!props.files[v]?.type.startsWith('image/'),
                      )
                    : undefined;
                const file = typeof id === 'string' ? props.files[id] : undefined;
                const image = !!file;
                return (
                    <li key={row.key} data-key={row.key}>
                        <button
                            type="button"
                            data-slot="gallery-card"
                            className={cn(
                                'grid w-full overflow-hidden rounded-md border text-left outline-none hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring',
                                pendingRow(row, props) && 'italic',
                            )}
                            onClick={() => props.onOpen(row)}
                        >
                            {cover && (
                                <span className="flex aspect-video items-center justify-center bg-muted text-muted-foreground">
                                    {image ? (
                                        <img
                                            src={fileUrl(id as string, file.thumb)}
                                            alt=""
                                            loading="lazy"
                                            className="size-full object-cover"
                                            data-part="cover"
                                        />
                                    ) : (
                                        <ImageOff aria-hidden className="size-6" />
                                    )}
                                </span>
                            )}
                            <span className="grid gap-1 p-3">
                                <span className="truncate text-sm font-medium">
                                    {title(row, props.fields, props.titleField)}
                                </span>
                                <EntryFields row={row} {...entryProps(props)} />
                            </span>
                        </button>
                    </li>
                );
            })}
        </ul>
    );
}
