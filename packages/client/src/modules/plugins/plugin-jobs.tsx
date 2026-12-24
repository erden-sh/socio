import { useEffect, useRef, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { PluginJobView } from '@socio/shared/plugins/plugin-jobs';

import { api } from '../../lib/api';

import type { InstalledRow } from './plugin-rows';

import { Badge } from '@/components/ui/badge';

/** What `GET /api/plugins/:id/jobs` answers (socio-157): the jobs a service plugin reports, as they stand now. */
export interface PluginJobs {
    jobs: PluginJobView[];
}

/** Only a service plugin reports jobs: it runs on its own, with its own identity. */
export const reportsJobs = (plugin: Pick<InstalledRow, 'mode'>) => plugin.mode !== 'bundled';

/** How many of a plugin's jobs keep failing, and how many stopped reporting. */
export interface JobTrouble {
    failing: number;
    stale: number;
}

/**
 * Counted by the health flags, not the state shown: a failing job that also
 * went silent (state `stale`) still counts as failing. Each job counts once,
 * failing first, as the admins' notices count them.
 */
export const jobTrouble = (jobs: readonly PluginJobView[]): JobTrouble => ({
    failing: jobs.filter((job) => job.failing).length,
    stale: jobs.filter((job) => job.stale && !job.failing).length,
});

/** The jobs in an answer, or none for an answer that has no list. */
const jobsOf = (answer: Partial<PluginJobs> | undefined) => (Array.isArray(answer?.jobs) ? answer.jobs : []);

/**
 * One plugin's jobs (socio-157), loaded again whenever `version` changes.
 * `undefined` while loading; `error` set when the load failed.
 */
export function usePluginJobs(id: string, active: boolean, version = 0) {
    const [jobs, setJobs] = useState<PluginJobView[]>();
    const [error, setError] = useState<unknown>();
    const shown = useRef(id);
    shown.current = id;
    useEffect(() => {
        if (!active) {
            setJobs(undefined);
            return;
        }
        let gone = false;
        api<Partial<PluginJobs>>(`/plugins/${encodeURIComponent(id)}/jobs`).then(
            (answer) => {
                if (!gone && shown.current === id) {
                    setJobs(jobsOf(answer));
                    setError(undefined);
                }
            },
            (failure: unknown) => {
                if (!gone && shown.current === id) {
                    setError(failure);
                }
            },
        );
        return () => {
            gone = true;
        };
    }, [id, active, version]);
    return { jobs, error };
}

/**
 * The trouble with each listed service plugin's jobs, by plugin id
 * (socio-157). A plugin whose jobs don't load has no badge: the list
 * stays as it was.
 */
export function usePluginJobTrouble(rows: readonly InstalledRow[] | undefined) {
    const ids = (rows ?? [])
        .filter(reportsJobs)
        .map((row) => row.id)
        .join('\n');
    const [trouble, setTrouble] = useState<ReadonlyMap<string, JobTrouble>>(new Map());
    useEffect(() => {
        if (!ids) {
            setTrouble(new Map());
            return;
        }
        let gone = false;
        void Promise.all(
            ids.split('\n').map((id) =>
                api<Partial<PluginJobs>>(`/plugins/${encodeURIComponent(id)}/jobs`).then(
                    (answer) => [id, jobTrouble(jobsOf(answer))] as const,
                    () => undefined,
                ),
            ),
        ).then((entries) => {
            if (!gone) {
                setTrouble(new Map(entries.filter((entry) => entry !== undefined)));
            }
        });
        return () => {
            gone = true;
        };
    }, [ids]);
    return trouble;
}

/** Badges for jobs that keep failing or stopped reporting (socio-157); nothing while every job is fine. */
export function JobBadges({ trouble }: { trouble?: JobTrouble }) {
    const { t } = useTranslation(['plugins']);
    if (!trouble) {
        return null;
    }
    return (
        <>
            {trouble.failing > 0 && (
                <Badge variant="destructive" data-part="plugin-job-failing">
                    {t('plugins:job-badge.failing', { count: trouble.failing })}
                </Badge>
            )}
            {trouble.stale > 0 && (
                <Badge variant="outline" data-part="plugin-job-stale">
                    {t('plugins:job-badge.stale', { count: trouble.stale })}
                </Badge>
            )}
        </>
    );
}
