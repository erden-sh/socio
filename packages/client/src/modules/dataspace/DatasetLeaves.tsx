/**
 * What loses its figures when a dataset is deleted or leaves a Space, told
 * before the person confirms. Only what they can see themselves is named;
 * that there may be more is said each time, so it never tells.
 */
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import type { DatasetUsesResponse } from '@socio/shared/dashboards/api';
import { listFormat } from '@socio/shared/locale';
import type { SpacePeopleView } from '@socio/shared/space-memory';
import type { Space } from '@socio/shared/types';

import { useErrorText } from '../../i18n/error-text';
import { onDemand } from '../../i18n/on-demand';
import { api, ApiError } from '../../lib/api';
import { useFlag } from '../../shell/flags';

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
import { Skeleton } from '@/components/ui/skeleton';

/** How many are named; the rest are counted. */
const NAMED = 5;
/** How long the person waits for the names before they may go on without them. */
const WAIT_MS = 5000;

const names = listFormat({ type: 'unit', style: 'short' });
/** The first few as one text, and how many it leaves out. */
const named = (all: string[]) => {
    const count = all.length - NAMED;
    const shown = { names: names.format(all.slice(0, NAMED)) };
    return count > 0 ? { ...shown, context: 'more' as const, count } : shown;
};

export interface DatasetUses {
    /** Absent while it is read, when that failed, and without dashboards. */
    found?: DatasetUsesResponse;
    failed: boolean;
    loading: boolean;
}

/** What uses the dataset, read once as the question opens. */
export function useDatasetUses(datasetId: string): DatasetUses {
    const on = useFlag('dashboards');
    const [read, setRead] = useState<{ of: string; found?: DatasetUsesResponse }>();
    useEffect(() => {
        if (!on) {
            return;
        }
        const ended = new AbortController();
        let current = true;
        const done = (found?: DatasetUsesResponse) => {
            if (current) {
                current = false;
                setRead({ of: datasetId, ...(found ? { found } : {}) });
            }
        };
        const late = setTimeout(() => {
            done();
            ended.abort();
        }, WAIT_MS);
        api<DatasetUsesResponse>(
            `/dashboards/over/${encodeURIComponent(datasetId)}`,
            'GET',
            undefined,
            ended.signal,
        ).then(done, () => done());
        return () => {
            current = false;
            clearTimeout(late);
            ended.abort();
        };
    }, [on, datasetId]);
    const now = read?.of === datasetId ? read : undefined;
    return {
        ...(now?.found ? { found: now.found } : {}),
        failed: on && !!now && !now.found,
        loading: on && !now,
    };
}

const Reading = () => <Skeleton aria-hidden="true" className="h-5 w-48 max-w-full" />;

/** In the question before a dataset is deleted, below what deleting does. */
export function LosesFigures({ uses: { found, failed, loading } }: { uses: DatasetUses }) {
    const { t } = useTranslation(['dataspace.dialogs']);
    const metricsOn = useFlag('metrics');
    if (!found && !failed && !loading) {
        return null;
    }
    const { dashboards = [], metrics = [] } = found ?? {};
    return (
        <div data-slot="dataset-uses" aria-busy={loading} className="grid gap-1 text-sm text-muted-foreground">
            {loading && <Reading />}
            {failed && <p>{t('dataspace.dialogs:uses.failed')}</p>}
            {(dashboards.length > 0 || metrics.length > 0) && (
                <p className="font-medium text-foreground">{t('dataspace.dialogs:uses.title')}</p>
            )}
            {dashboards.length > 0 && (
                <p>{t('dataspace.dialogs:uses.dashboards', named(dashboards.map(({ title }) => title)))}</p>
            )}
            {metrics.length > 0 && (
                <p>{t('dataspace.dialogs:uses.metrics', named(metrics.map(({ label }) => label)))}</p>
            )}
            {!loading && <p>{t('dataspace.dialogs:uses.hidden', metricsOn ? { context: 'metrics' } : {})}</p>}
        </div>
    );
}

/** Whether anyone but this person reads a dataset for its being in the Space. When that can't be told, yes. */
export async function othersRead(space: Pick<Space, 'id' | 'private'> | undefined, userId: string) {
    if (!space?.private) {
        return true;
    }
    try {
        const { membersOnly, people } = await api<SpacePeopleView>(`/spaces/${encodeURIComponent(space.id)}/people`);
        return !membersOnly || people.some((person) => person.userId !== userId);
    } catch {
        return true;
    }
}

/** Asks before a dataset leaves a Space, for another or for none. */
export const LeaveSpaceDialog = onDemand(
    ['dataspace.dialogs'],
    function LeaveSpaceDialog({
        datasetId,
        name,
        from,
        to,
        spaces,
        onClose,
        moved,
    }: {
        datasetId: string;
        name: string;
        /** The Space it is in, and the one it goes to; null: none. */
        from: string;
        to: string | null;
        spaces: ReadonlyArray<Pick<Space, 'id' | 'name'>>;
        onClose: () => void;
        /** Something changed: the page reads the dataset again. */
        moved: () => Promise<unknown>;
    }) {
        const { t } = useTranslation(['dataspace.dialogs']);
        const message = useErrorText(['dataspace', 'common']);
        const { found, failed, loading } = useDatasetUses(datasetId);
        const [busy, setBusy] = useState(false);
        const nameOf = (id: string | null) => spaces.find((space) => space.id === id)?.name;
        const fromName = nameOf(from) ?? t('dataspace.dialogs:leave-space.its-space');
        // Those people in the Space may have open. A draft or a personal one is nobody else's,
        // and who opens one in the Space it goes to reads it there.
        const theirs = (found?.dashboards ?? []).filter(
            ({ status, spaceId }) => status === 'published' && spaceId !== null && spaceId !== to,
        );
        const go = async () => {
            setBusy(true);
            try {
                await api(`/data/datasets/${encodeURIComponent(datasetId)}`, 'PATCH', {
                    sharedSpaceId: to,
                    fromSpaceId: from,
                });
                await moved();
                onClose();
            } catch (e) {
                // By someone else, meanwhile: what was asked isn't what would have happened.
                if (e instanceof ApiError && e.code === 'dataspace.dataset_moved') {
                    toast.error(t('dataspace.dialogs:leave-space.changed', { name }));
                    await moved();
                    onClose();
                    return;
                }
                toast.error(message(e, t('dataspace.dialogs:leave-space.failed')));
                setBusy(false);
            }
        };
        return (
            <AlertDialog open onOpenChange={(open) => !open && !busy && onClose()}>
                <AlertDialogContent
                    data-slot="dataset-leaves"
                    className="max-h-[90dvh] overflow-y-auto [overflow-wrap:anywhere]"
                >
                    <AlertDialogHeader>
                        <AlertDialogTitle>
                            {to === null
                                ? t('dataspace.dialogs:leave-space.title', { name, from: fromName })
                                : t('dataspace.dialogs:leave-space.title_move', {
                                      name,
                                      from: fromName,
                                      to: nameOf(to) ?? '',
                                  })}
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                            {t('dataspace.dialogs:leave-space.body', { from: fromName })}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    {(found || failed || loading) && (
                        <div
                            data-slot="dataset-uses"
                            aria-busy={loading}
                            className="grid gap-1 text-sm text-muted-foreground"
                        >
                            {loading && <Reading />}
                            {failed && <p>{t('dataspace.dialogs:uses.failed')}</p>}
                            {theirs.length > 0 && (
                                <p>
                                    {t('dataspace.dialogs:leave-space.stops', named(theirs.map(({ title }) => title)))}
                                </p>
                            )}
                            {!loading && <p>{t('dataspace.dialogs:uses.hidden')}</p>}
                        </div>
                    )}
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={busy}>{t('dataspace.dialogs:cancel')}</AlertDialogCancel>
                        <Button disabled={busy || loading} onClick={() => void go()}>
                            {to === null
                                ? t('dataspace.dialogs:leave-space.confirm')
                                : t('dataspace.dialogs:leave-space.confirm_move')}
                        </Button>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        );
    },
);
