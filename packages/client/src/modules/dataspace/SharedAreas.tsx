import { useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import type { SharedAreaView, SharedOrigin } from '@socio/shared/data-types';

import { ConfirmDelete } from '../../components/confirm-delete';
import { useErrorText } from '../../i18n/error-text';
import { onDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';

import { formatTime } from './format';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

/** Who added or changed an item, how, and when; or that nobody recorded it. */
function useOrigin() {
    const { t } = useTranslation(['dataspace.page']);
    return (value: SharedOrigin | null) =>
        value
            ? t('dataspace.page:shared.origin', {
                  by: value.by ?? t('dataspace.page:shared.unknown-contributor'),
                  via: t(`dataspace.page:shared.via.${value.via}`),
                  when: formatTime(value.at),
              })
            : t('dataspace.page:shared.not-recorded');
}

/** Company socio data is shared with its users; personal data stays separate. */
export function SharedAreas({ areas, reload }: { areas: SharedAreaView[]; reload: () => Promise<unknown> }) {
    const { t } = useTranslation(['dataspace.page']);
    const origin = useOrigin();
    const [remove, setRemove] = useState<{ label: string; path: string }>();
    return (
        <div className="grid gap-4" data-slot="shared-areas">
            <p className="text-sm text-muted-foreground">{t('dataspace.page:shared.intro')}</p>
            {!areas.length && <p>{t('dataspace.page:shared.empty')}</p>}
            {areas.map((area) => {
                const base = `/data/shared/${encodeURIComponent(area.dotId)}`;
                const name = area.dotName ?? t('dataspace.page:shared.deleted-socio');
                return (
                    <Card key={area.dotId}>
                        <CardHeader>
                            <CardTitle>
                                {area.archived ? t('dataspace.page:shared.archived', { socio: name }) : name}
                            </CardTitle>
                            <CardDescription>
                                {area.retentionDays
                                    ? t('dataspace.page:shared.retention', {
                                          size: area.totalBytes,
                                          count: area.retentionDays,
                                      })
                                    : t('dataspace.page:shared.kept', { size: area.totalBytes })}
                            </CardDescription>
                        </CardHeader>
                        <CardContent className="grid gap-4">
                            {area.dataset && area.dataset.tables.length > 0 && (
                                <section aria-label={t('dataspace.page:shared.tables-label')} className="grid gap-2">
                                    <h3 className="font-medium">{t('dataspace.page:shared.tables')}</h3>
                                    {area.dataset.tables.map((table) => (
                                        <div
                                            key={table.name}
                                            className="flex flex-wrap items-center justify-between gap-2 border-b pb-2"
                                        >
                                            <div>
                                                <Link className="underline" to={`/data/datasets/${area.dataset!.id}`}>
                                                    {table.name}
                                                </Link>
                                                <p className="text-sm text-muted-foreground">
                                                    {t('dataspace.page:shared.table-size', {
                                                        count: table.rowCount,
                                                        size: table.sizeBytes,
                                                    })}
                                                </p>
                                                <p className="text-xs text-muted-foreground">
                                                    {t('dataspace.page:shared.added', {
                                                        origin: origin(table.created),
                                                    })}
                                                </p>
                                                {table.changed && (
                                                    <p className="text-xs text-muted-foreground">
                                                        {t('dataspace.page:shared.changed', {
                                                            origin: origin(table.changed),
                                                        })}
                                                    </p>
                                                )}
                                            </div>
                                            <Button
                                                variant="outline"
                                                onClick={() =>
                                                    setRemove({
                                                        label: table.name,
                                                        path: `${base}/tables/${encodeURIComponent(table.name)}`,
                                                    })
                                                }
                                            >
                                                {t('dataspace.page:shared.delete-table')}
                                            </Button>
                                        </div>
                                    ))}
                                </section>
                            )}
                            {area.files.length > 0 && (
                                <section aria-label={t('dataspace.page:shared.files-label')} className="grid gap-2">
                                    <h3 className="font-medium">{t('dataspace.page:shared.files')}</h3>
                                    {area.files.map((file) => (
                                        <div
                                            key={file.path}
                                            className="flex flex-wrap items-center justify-between gap-2 border-b pb-2"
                                        >
                                            <div>
                                                <a
                                                    className="underline"
                                                    href={`/api${base}/files/raw?path=${encodeURIComponent(file.path)}`}
                                                    download
                                                >
                                                    {file.path}
                                                </a>
                                                <p className="text-sm text-muted-foreground">
                                                    {t('dataspace.page:shared.file-size', {
                                                        size: file.size,
                                                        origin: origin(file.added),
                                                    })}
                                                </p>
                                            </div>
                                            <Button
                                                variant="outline"
                                                onClick={() =>
                                                    setRemove({
                                                        label: file.path,
                                                        path: `${base}/files?path=${encodeURIComponent(file.path)}`,
                                                    })
                                                }
                                            >
                                                {t('dataspace.page:shared.delete-file')}
                                            </Button>
                                        </div>
                                    ))}
                                </section>
                            )}
                        </CardContent>
                    </Card>
                );
            })}
            {remove && (
                <DeleteSharedItem
                    label={remove.label}
                    path={remove.path}
                    onClose={() => setRemove(undefined)}
                    reload={reload}
                />
            )}
        </div>
    );
}

/** Asks before a shared table or file goes; its words load on demand (dataspace.dialogs). */
const DeleteSharedItem = onDemand(
    ['dataspace.dialogs'],
    function DeleteSharedItem({
        label,
        path,
        onClose,
        reload,
    }: {
        label: string;
        path: string;
        onClose: () => void;
        reload: () => Promise<unknown>;
    }) {
        const { t } = useTranslation(['dataspace.dialogs']);
        const message = useErrorText(['dataspace', 'common']);
        return (
            <ConfirmDelete
                title={t('dataspace.dialogs:shared-delete.title', { name: label })}
                action={t('dataspace.dialogs:delete')}
                onClose={onClose}
                onConfirm={async () => {
                    try {
                        await api(path, 'DELETE');
                        onClose();
                        await reload();
                    } catch (error) {
                        toast.error(message(error, t('dataspace.dialogs:shared-delete.failed')));
                    }
                }}
            >
                {t('dataspace.dialogs:shared-delete.body')}
            </ConfirmDelete>
        );
    },
);
