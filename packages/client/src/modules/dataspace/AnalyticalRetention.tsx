import { useState } from 'react';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import {
    ANALYTICAL_RETAIN_DAYS_MAX,
    type AnalyticalRetention,
    type AnalyticalRetentionPreview,
} from '@socio/shared/dataspace/analytics';

import { useErrorText } from '../../i18n/error-text';
import { onDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';

import { fieldClass } from './format';

import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

/**
 * Where an analytical table's retention comes from, in a sentence (CB-387),
 * in the dataset page's words (dataspace.dataset).
 */
export function useRetentionLine() {
    const { t } = useTranslation(['dataspace.dataset']);
    return (retention: AnalyticalRetention) =>
        t('dataspace.dataset:tables.retention', {
            keeps: retention.days
                ? t('dataspace.dataset:tables.keeps-days', { count: retention.days })
                : t('dataspace.dataset:tables.keeps-all'),
            source: t(`dataspace.dataset:tables.source.${retention.source}`),
        });
}

/** What a change would make the retention: days, null to keep everything. */
type Change = { days: number | null } | { clear: true };

/**
 * An admin's retention override on an analytical table (CB-387): days, or
 * keep everything, which wins over the plugin's manifest until cleared.
 * Before a value that drops more is saved, the server's preview says what
 * the next nightly run would drop, and the admin confirms it. A plugin's
 * admin control, so its words load on demand (dataspace.retention).
 */
export const AnalyticalRetentionControl = onDemand(
    ['dataspace.retention'],
    function AnalyticalRetentionControl({
        base,
        table,
        retention,
        saved,
    }: {
        /** `/data/datasets/<id>`. */
        base: string;
        table: string;
        retention: AnalyticalRetention;
        saved: () => unknown;
    }) {
        const { t } = useTranslation(['dataspace.retention']);
        const message = useErrorText(['dataspace', 'common']);
        const keeps = (days: number | null) =>
            days ? t('dataspace.retention:days', { count: days }) : t('dataspace.retention:every');
        const [value, setValue] = useState(String(retention.days ?? ''));
        const [busy, setBusy] = useState(false);
        const [confirm, setConfirm] = useState<{ change: Change; preview: AnalyticalRetentionPreview }>();
        const path = `${base}/tables/${encodeURIComponent(table)}/retention`;
        const save = async (change: Change) => {
            setBusy(true);
            try {
                await ('clear' in change ? api(path, 'DELETE') : api(path, 'PUT', { days: change.days }));
                setConfirm(undefined);
                toast.success(t('dataspace.retention:saved'));
                await saved();
            } catch (e) {
                toast.error(message(e, t('dataspace.retention:save-failed')));
            } finally {
                setBusy(false);
            }
        };
        /** Saves at once unless the change would drop partitions now: then it asks first. */
        const ask = async (change: Change) => {
            const next = 'clear' in change ? (retention.declared ?? retention.workspaceDefault) : change.days;
            const lower = next !== null && (retention.days === null || next < retention.days);
            if (!lower) {
                return save(change);
            }
            setBusy(true);
            try {
                const preview = await api<AnalyticalRetentionPreview>(`${path}/preview?days=${next}`);
                if (!preview.partitions) {
                    return await save(change);
                }
                setConfirm({ change, preview });
            } catch (e) {
                toast.error(message(e, t('dataspace.retention:preview-failed')));
            } finally {
                setBusy(false);
            }
        };
        const days = Number(value);
        const valid = /^\d+$/.test(value.trim()) && days >= 1 && days <= ANALYTICAL_RETAIN_DAYS_MAX;
        return (
            <div className="grid gap-2" data-slot="table-retention-control">
                <div className="flex flex-wrap items-end gap-2">
                    <label className="grid gap-1">
                        {t('dataspace.retention:keep-label')}
                        <input
                            type="number"
                            min={1}
                            max={ANALYTICAL_RETAIN_DAYS_MAX}
                            inputMode="numeric"
                            aria-label={t('dataspace.retention:days-label', { table })}
                            className={`${fieldClass} w-32`}
                            value={value}
                            onChange={(event) => setValue(event.target.value)}
                        />
                    </label>
                    <Button variant="outline" size="sm" disabled={busy || !valid} onClick={() => void ask({ days })}>
                        {t('dataspace.retention:save')}
                    </Button>
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => void ask({ days: null })}>
                        {t('dataspace.retention:keep-all')}
                    </Button>
                    {retention.source === 'override' && (
                        <Button variant="outline" size="sm" disabled={busy} onClick={() => void ask({ clear: true })}>
                            {t('dataspace.retention:clear', {
                                keeps: keeps(retention.declared ?? retention.workspaceDefault),
                            })}
                        </Button>
                    )}
                </div>
                <p>
                    {t('dataspace.retention:explain', {
                        declared: retention.declared
                            ? t('dataspace.retention:days', { count: retention.declared })
                            : t('dataspace.retention:none'),
                        fallback: keeps(retention.workspaceDefault),
                    })}
                </p>
                {confirm && (
                    <AlertDialog open onOpenChange={(open) => !open && setConfirm(undefined)}>
                        <AlertDialogContent>
                            <AlertDialogHeader>
                                <AlertDialogTitle>
                                    {t('dataspace.retention:confirm.title', {
                                        table,
                                        keeps: keeps(confirm.preview.days),
                                    })}
                                </AlertDialogTitle>
                                <AlertDialogDescription data-slot="table-retention-preview">
                                    {t('dataspace.retention:confirm.body', {
                                        partitions: t('dataspace.retention:confirm.partitions', {
                                            count: confirm.preview.partitions,
                                        }),
                                        first: confirm.preview.firstPartition ?? '',
                                        last: confirm.preview.lastPartition ?? '',
                                        rows: t('dataspace.retention:confirm.rows', { count: confirm.preview.rows }),
                                        size: confirm.preview.bytes,
                                    })}
                                </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                                <AlertDialogCancel>{t('dataspace.retention:confirm.cancel')}</AlertDialogCancel>
                                <Button variant="destructive" disabled={busy} onClick={() => void save(confirm.change)}>
                                    {t('dataspace.retention:confirm.drop')}
                                </Button>
                            </AlertDialogFooter>
                        </AlertDialogContent>
                    </AlertDialog>
                )}
            </div>
        );
    },
);
