import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import {
    DASHBOARD_EDIT_FORM,
    DASHBOARD_ROUTE_CODES,
    type DashboardMetricInfo,
    type DashboardResponse,
    type DashboardValidation,
} from '@socio/shared/dashboards/api';
import { formatMoment } from '@socio/shared/dashboards/blocks';
import type { DashboardCheckResult } from '@socio/shared/dashboards/evaluate';
import { metricQueries, queryMetrics } from '@socio/shared/dashboards/metric-refs';
import type { SpecProblem } from '@socio/shared/dataset-query/spec';

import { useErrorText } from '../../i18n/error-text';
import { postWrite } from '../../lib/change-channel';

import { type Compared, isCompared } from './ComparedMetric';
import { FailingChecks } from './FailingChecks';
import { useProblemLine } from './problem-line';
import { send } from './send';

import { Button } from '@/components/ui/button';

export type Dashboard = DashboardResponse['dashboard'];
/** As it was written, with the versions its metrics are at. */
type Written = {
    metrics: Record<string, { version: number }>;
    blocks: Record<string, { title?: string; query?: { block?: string } }>;
};
export const writtenOf = (dashboard: Dashboard) => dashboard.definition as unknown as Written;
/** Its metrics that have a newer version. */
export const newerIn = (dashboard: Dashboard) =>
    Object.entries(dashboard.metrics?.names ?? {}).flatMap(([name, info]) =>
        'newer' in info && info.newer
            ? [[name, { ...info, newer: info.newer } as DashboardMetricInfo & { newer: { version: number } }] as const]
            : [],
    );
const idOf = ({ path, code }: SpecProblem) => `${path} ${code ?? ''}`;
/**
 * Whether a problem that is there with none of `movable` moved, and with all of them, is sure to be there whatever is
 * chosen: with one of them it is, and so where its place depends on one at most. With two, moving one alone may be
 * what mends it, and where that can't be told, the choice is theirs to try.
 */
function isAlways({ path }: SpecProblem, { blocks }: Written, movable: readonly string[]): boolean {
    const [, where, name = ''] = /^\$\.(blocks|metrics)\.(\w+)/.exec(path) ?? [];
    if (movable.length <= 1 || where === 'metrics') {
        return true;
    }
    if (where !== 'blocks') {
        return false;
    }
    // A block may show another one's query.
    const shared = blocks[name]?.query?.block;
    const read = { [name]: blocks[name], ...(shared === undefined ? {} : { [shared]: blocks[shared] }) };
    const named = metricQueries(read).flatMap(({ query }) => queryMetrics(query));
    return named.length > 0 && movable.filter((metric) => named.includes(metric)).length <= 1;
}

/** The definition with these metrics at those versions. */
const movedTo = (definition: Written, versions: Record<string, number>): Written => ({
    ...definition,
    metrics: {
        ...definition.metrics,
        ...Object.fromEntries(
            Object.entries(versions).map(([name, version]) => [name, { ...definition.metrics[name], version }]),
        ),
    },
});

/**
 * One save that moves a dashboard to the versions a person ticks, as they compared them. What keeps it from being
 * saved is said before anything is ticked (`stuck`), and what the choice can't do before it is saved. When the
 * dashboard isn't what they looked at any more, nothing is saved, and `reload` shows it as it is.
 */
export function useMoveVersions(
    dashboard: Dashboard | undefined,
    compared: Readonly<Record<string, Compared>>,
    /** Its signal ends when the page shows something else (`CompareVersions`), or is left. */
    showing: RefObject<AbortController | undefined>,
    reload: () => Promise<void>,
) {
    const { t } = useTranslation(['dashboards.newer']);
    const errorText = useErrorText(['dashboards']);
    const say = useProblemLine();
    const navigate = useNavigate();
    const id = dashboard?.id;
    const written = dashboard && writtenOf(dashboard);
    const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
    /** What keeps it from being saved whatever is moved. */
    const [stuck, setStuck] = useState<SpecProblem[]>([]);
    /** Why the choice `of` these versions can't be saved, or wasn't: said of no other choice. */
    const [refusal, setRefusal] = useState<{
        of: string;
        checks?: DashboardCheckResult[];
        problems?: SpecProblem[];
        /** Before it was tried. */
        ahead?: true;
        refreshed?: true;
    }>();
    const [busy, setBusy] = useState(false);
    const alert = useRef<HTMLDivElement>(null);

    /** What a save of it would say; nothing when that can't be told now: then the save does. */
    const problemsOf = useCallback(
        async (definition: Written): Promise<SpecProblem[]> => {
            const answer = await send<DashboardValidation>('/dashboards/validate', 'POST', {
                definition,
                dashboard: id,
            });
            return answer.ok ? answer.data.problems : [];
        },
        [id],
    );
    const newest = JSON.stringify(
        Object.fromEntries((dashboard ? newerIn(dashboard) : []).map(([name, { newer }]) => [name, newer.version])),
    );
    useEffect(() => {
        setTicked(new Set());
        setStuck([]);
        // What was refused is of what they had ticked; that the page is another now stays said.
        setRefusal((was) => (was?.refreshed ? was : undefined));
        if (!written || newest === '{}') {
            return;
        }
        let gone = false;
        void (async () => {
            const asIs = await problemsOf(written);
            if (!asIs.length || gone) {
                return;
            }
            // Moving may be what mends it, such as after a unit changed.
            const versions = JSON.parse(newest) as Record<string, number>;
            const after = await problemsOf(movedTo(written, versions));
            const moved = new Set(after.map(idOf));
            if (!gone) {
                setStuck(
                    asIs.filter(
                        (problem) => moved.has(idOf(problem)) && isAlways(problem, written, Object.keys(versions)),
                    ),
                );
            }
        })();
        return () => {
            gone = true;
        };
    }, [written, newest, problemsOf]);
    const versions = Object.fromEntries(
        [...ticked].flatMap((metric) => {
            const one = compared[metric];
            return isCompared(one) ? [[metric, one.to.version] as const] : [];
        }),
    );
    const chosen = JSON.stringify(versions);
    const refused = refusal?.of === chosen ? refusal : undefined;
    useEffect(() => {
        if (refused && !refused.ahead) {
            alert.current?.focus();
        }
    }, [refused]);
    /** The choice by now, for an answer that comes later than a render. */
    const latest = useRef(chosen);
    useEffect(() => {
        latest.current = chosen;
        // Gone for good: a choice made again is checked again.
        setRefusal((was) => (was?.of === chosen ? was : undefined));
    }, [chosen]);
    /** Ends the check of the choice before a save: the save's own answer is the newer one. */
    const endCheck = useRef<() => void>(undefined);
    useEffect(() => {
        if (!written || chosen === '{}') {
            return;
        }
        let gone = false;
        // Once they stop ticking: a person has so many checks a minute.
        const soon = setTimeout(() => {
            void problemsOf(movedTo(written, JSON.parse(chosen) as Record<string, number>)).then((problems) => {
                if (!gone) {
                    setRefusal(problems.length ? { of: chosen, problems, ahead: true } : undefined);
                }
            });
        }, 400);
        return (endCheck.current = () => {
            gone = true;
            clearTimeout(soon);
        });
    }, [chosen, written, problemsOf]);

    const tick = (metric: string, is: boolean) => {
        // Over what is ticked by now: keeping a version unticks it once the server has answered.
        setTicked((now) => {
            const next = new Set(now);
            next[is ? 'add' : 'delete'](metric);
            return next;
        });
    };
    const save = async () => {
        const path = `/dashboards/${encodeURIComponent(id!)}`;
        const { signal } = showing.current!;
        endCheck.current?.();
        setBusy(true);
        setRefusal(undefined);
        const answer = await send<DashboardResponse>(`${path}?${DASHBOARD_EDIT_FORM}`, 'PUT', {
            baseVersion: dashboard!.version,
            definition: movedTo(written!, versions),
        });
        if (answer.ok) {
            postWrite(path);
            toast.success(t('dashboards.newer:saved'));
            if (!showing.current!.signal.aborted) {
                await navigate(path);
            }
            return;
        }
        const { checks, problems, error } = answer;
        if (!signal.aborted && 'code' in error && error.code === DASHBOARD_ROUTE_CODES.conflict) {
            setRefusal({ of: '{}', refreshed: true });
            await reload();
        } else if (!signal.aborted && latest.current === chosen && (checks || problems)) {
            setRefusal({ of: chosen, ...(checks ? { checks } : {}), ...(problems ? { problems } : {}) });
        } else {
            // Its reasons, if any, are of what they had chosen then.
            toast.error(errorText(error, t('dashboards.newer:save-error')));
        }
        setBusy(false);
    };
    const list = (problems: readonly SpecProblem[]) => (
        <ul className="grid list-disc gap-1 pl-5">
            {/* Two places of one block may have the same to say. */}
            {[...new Set(problems.map(say))].map((line) => (
                <li key={line}>{line}</li>
            ))}
        </ul>
    );
    /** The days a level's newer version has no figures of, and the one before it had. */
    const losses = Object.keys(versions).flatMap((metric) => {
        const { from, to } = compared[metric] as Extract<Compared, { figures: unknown }>;
        const [had, has] = [from.recordedFrom, to.recordedFrom];
        if (has === undefined || had === null || (has !== null && had !== undefined && has <= had)) {
            return [];
        }
        const of = { version: to.version, label: to.label };
        return [
            has === null
                ? t('dashboards.newer:loss-all', of)
                : t('dashboards.newer:loss', { ...of, day: formatMoment(has) }),
        ];
    });
    const chosenAny = Object.keys(versions).length > 0;
    const isPublished = dashboard?.status === 'published';
    const isStuck = stuck.length > 0;
    return {
        ...{ ticked, tick, busy },
        /** Nothing can be moved. */
        disabled: busy || isStuck,
        /** Why nothing can, above all else. */
        stuck: isStuck && (
            <div role="alert" className="grid gap-2 rounded-2xl border bg-card p-5">
                <p className="font-medium">{t('dashboards.newer:stuck')}</p>
                {list(stuck)}
            </div>
        ),
        /** The button, with what it does and why it didn't; `back` beside it. */
        save: (back: ReactNode) => (
            <>
                {refused && (
                    <div ref={alert} tabIndex={-1} role="alert" className="grid gap-2 outline-none">
                        {refused.refreshed && <p>{t('dashboards.newer:refreshed')}</p>}
                        {refused.checks && <FailingChecks action="save" checks={refused.checks} />}
                        {refused.problems && (
                            <>
                                <p className="font-medium">
                                    {t(refused.ahead ? 'dashboards.newer:cant-save' : 'dashboards.newer:not-saved')}
                                </p>
                                {list(refused.problems)}
                            </>
                        )}
                    </div>
                )}
                {losses.map((loss) => (
                    <p key={loss} data-slot="compare-loss" className="rounded-md bg-muted px-3 py-2">
                        {loss}
                    </p>
                ))}
                {!isStuck && (chosenAny ? isPublished : true) && (
                    <p className="text-muted-foreground">
                        {t(chosenAny ? 'dashboards.newer:everyone' : 'dashboards.newer:choose')}
                    </p>
                )}
                <div className="flex flex-wrap items-center gap-2 max-[700px]:grid">
                    <Button
                        className="max-[700px]:min-h-11"
                        disabled={busy || !chosenAny || isStuck || !!refused?.ahead}
                        onClick={() => void save()}
                    >
                        {t(isPublished ? 'dashboards.newer:save-everyone' : 'dashboards.newer:save')}
                    </Button>
                    {back}
                </div>
            </>
        ),
    };
}
