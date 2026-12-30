import { ChevronLeft } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import {
    DASHBOARD_EDIT_FORM,
    DASHBOARD_ROUTE_CODES,
    type DashboardResponse,
    type DashboardValidation,
} from '@socio/shared/dashboards/api';
import type { DashboardCheckResult } from '@socio/shared/dashboards/evaluate';
import { FIRST_RANGE, versionOn, type AddedBlock, type WrittenDashboard } from '@socio/shared/dashboards/metric-block';
import { rangeParam } from '@socio/shared/dashboards/range';
import type { QueryWindow, SpecProblem } from '@socio/shared/dataset-query/spec';
import type { MetricSummary } from '@socio/shared/metrics/api';

import { useErrorText } from '../../i18n/error-text';
import { onDemand } from '../../i18n/on-demand';
import { api, ApiError } from '../../lib/api';
import { postWrite } from '../../lib/change-channel';

import { FailingChecks } from './FailingChecks';
import { MetricList } from './MetricList';
import { send } from './send';
import { CHECK_WAIT_MS, Problems, ShowMetric } from './ShowMetric';
import './add-block.css';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { useIsMobile } from '@/hooks/use-mobile';

type Dashboard = DashboardResponse['dashboard'];
/** A metric picked from the list, at the version a block would use. */
interface Picked {
    metric: MetricSummary;
    version: number;
}

export interface AddBlockProps {
    dashboardId: string;
    open: boolean;
    /** The dates chosen on the page, when they aren't the dashboard's own. */
    chosenRange: QueryWindow | undefined;
    /** The zone the page's days are in, once it is known. */
    timeZone: string | undefined;
    onClose: () => void;
    /** It was saved with the block of this name. */
    onAdded: (block: string) => void;
}

/** What a person sees before they add a block: who will see it, what it shows and over which dates. */
const looksLike = ({ status, spaceId }: Dashboard, added: AddedBlock, metric: string) =>
    added.ok &&
    JSON.stringify([
        ...[status, spaceId, added.definition.timeZone, added.newRange, rangeParam(added.definition)?.default],
        ...[added.definition.metrics[metric], added.definition.blocks[added.block]],
    ]);

/**
 * Adds a block to a dashboard by picking a metric: which one, how to show it,
 * and what it will look like. Beside the page on a wide screen, over it on a
 * narrow one. It reads the dashboard afresh each time it opens.
 */
function WordedAddBlock({ open, onClose, ...props }: AddBlockProps) {
    const { t } = useTranslation(['dashboards.add']);
    const narrow = useIsMobile();
    return (
        <Sheet open={open} onOpenChange={(is) => !is && onClose()}>
            <SheetContent
                side={narrow ? 'bottom' : 'right'}
                data-slot="add-block"
                className={
                    narrow
                        ? 'h-[94dvh] gap-0 overflow-y-auto rounded-t-2xl p-0 outline-none'
                        : 'w-full gap-0 overflow-y-auto p-0 outline-none sm:max-w-md'
                }
                // The panel, not its close button: a screen reader starts at the title.
                onOpenAutoFocus={(event) => {
                    event.preventDefault();
                    (event.currentTarget as HTMLElement).focus();
                }}
            >
                <SheetDescription className="sr-only">{t('dashboards.add:about')}</SheetDescription>
                <Steps {...props} onClose={onClose} />
            </SheetContent>
        </Sheet>
    );
}

function Steps({ dashboardId, chosenRange, timeZone, onClose, onAdded }: Omit<AddBlockProps, 'open'>) {
    const { t } = useTranslation(['dashboards.add', 'dashboards']);
    const errorText = useErrorText(['dashboards']);
    const [dashboard, setDashboard] = useState<Dashboard>();
    const [failure, setFailure] = useState<unknown>();
    /** What keeps the dashboard from being saved as it is, so with anything added too. */
    const [stuck, setStuck] = useState<{ version: number; problems: SpecProblem[] }>();
    const [tries, setTries] = useState(0);
    const [picked, setPicked] = useState<Picked>();
    const [busy, setBusy] = useState(false);
    const [refused, setRefused] = useState<{
        checks?: DashboardCheckResult[];
        problems?: SpecProblem[];
        text?: string;
    }>();
    const title = useRef<HTMLHeadingElement>(null);
    const path = `/dashboards/${encodeURIComponent(dashboardId)}`;
    /** What a save would say of it as this dashboard; nothing when that can't be told now: then the save does. */
    const check = useCallback(
        async (definition: WrittenDashboard) => {
            const body = { definition, dashboard: dashboardId };
            const answered = await send<DashboardValidation>('/dashboards/validate', 'POST', body);
            return answered.ok ? answered.data.problems : undefined;
        },
        [dashboardId],
    );

    useEffect(() => {
        const ended = new AbortController();
        setFailure(undefined);
        api<DashboardResponse>(`${path}?${DASHBOARD_EDIT_FORM}`, 'GET', undefined, ended.signal).then(
            (answer) => {
                if (ended.signal.aborted) {
                    return;
                }
                // Someone who can't read all its data can't save it: said before they choose anything.
                const open = () => !ended.signal.aborted && setDashboard((newer) => newer ?? answer.dashboard);
                const late = setTimeout(open, CHECK_WAIT_MS);
                void check(answer.dashboard.definition as WrittenDashboard).then((problems) => {
                    clearTimeout(late);
                    if (!ended.signal.aborted && problems?.length) {
                        setStuck({ version: answer.dashboard.version, problems });
                    }
                    open();
                });
            },
            (error: unknown) => !ended.signal.aborted && setFailure(error),
        );
        return () => ended.abort();
    }, [path, check, tries]);

    const add = async (block: (definition: WrittenDashboard) => AddedBlock) => {
        setBusy(true);
        setRefused(undefined);
        const picks = picked!;
        const from = dashboard!;
        let on = from;
        const seen = looksLike(from, block(from.definition as WrittenDashboard), picks.metric.metric);
        // Someone else's save in between changes nothing here: the block goes on theirs, a few times at most.
        for (let tried = 0; tried < 3; tried++) {
            const next = block(on.definition as WrittenDashboard);
            if (!next.ok) {
                break;
            }
            const answered = await send<DashboardResponse>(`${path}?${DASHBOARD_EDIT_FORM}`, 'PUT', {
                baseVersion: on.version,
                definition: next.definition,
            });
            if (answered.ok) {
                postWrite(path);
                setBusy(false);
                onAdded(next.block);
                return;
            }
            const { current, checks, problems, error } = answered;
            if (!(error instanceof ApiError && error.code === DASHBOARD_ROUTE_CODES.conflict && current)) {
                setBusy(false);
                setRefused(
                    checks
                        ? { checks }
                        : problems
                          ? { problems }
                          : { text: errorText(error, t('dashboards.add:not-added')) },
                );
                return;
            }
            on = current;
            // What the person looked at isn't so any more: they look again.
            if (looksLike(on, block(on.definition as WrittenDashboard), picks.metric.metric) !== seen) {
                break;
            }
        }
        setBusy(false);
        setDashboard(on);
        const used = versionOn(on.definition as WrittenDashboard, picks.metric.metric);
        if (used !== undefined) {
            setPicked({ ...picks, version: used });
        }
        setRefused({ text: t('dashboards.add:changed') });
    };

    const def = dashboard?.definition as WrittenDashboard | undefined;
    // The page's own may be older than this dashboard, which is what a save changes.
    const range = chosenRange ?? (def && rangeParam(def)?.default) ?? FIRST_RANGE;
    const go = (to: Picked | undefined) => {
        setPicked(to);
        setRefused(undefined);
        // The step changed under the person: they go on from its title.
        requestAnimationFrame(() => title.current?.focus());
    };
    const basis = picked?.metric.unit.unit === 'money' ? picked.metric.unit.basis : undefined;
    return (
        <div className="add-block">
            <SheetHeader className="-mt-1 min-h-9 flex-row items-center gap-1 p-0 pr-10">
                {picked && (
                    <Button
                        variant="ghost"
                        size="icon"
                        className="-my-1 -ml-2 shrink-0 max-[700px]:size-11"
                        aria-label={t('dashboards.add:back')}
                        onClick={() => go(undefined)}
                    >
                        <ChevronLeft />
                    </Button>
                )}
                <SheetTitle
                    ref={title}
                    tabIndex={-1}
                    className="flex min-w-0 flex-wrap items-center gap-2 text-lg outline-none"
                >
                    {picked ? picked.metric.label : t('dashboards.add:title')}
                    {basis && <Badge variant="secondary">{t(`dashboards:explain.basis.${basis}`)}</Badge>}
                </SheetTitle>
            </SheetHeader>
            {failure ? (
                <div role="alert" className="grid justify-items-start gap-2 text-sm">
                    <p className="text-destructive">{errorText(failure, t('dashboards:page.error'))}</p>
                    <Button variant="outline" size="sm" onClick={() => setTries((n) => n + 1)}>
                        {t('dashboards:page.retry')}
                    </Button>
                </div>
            ) : stuck && stuck.version === dashboard?.version ? (
                <div role="alert" className="grid gap-2 text-sm" data-slot="add-block-stuck">
                    {stuck.problems.some(({ code }) => code === 'metric_unread') ? (
                        <p>{t('dashboards.add:stuck.unread')}</p>
                    ) : (
                        <>
                            <p>{t('dashboards.add:stuck.problems')}</p>
                            <Problems problems={stuck.problems} />
                        </>
                    )}
                </div>
            ) : !dashboard || !def ? (
                <Skeleton className="h-40" />
            ) : (
                <>
                    {/* It stays while a metric is looked at, with what was searched for and read. */}
                    <div hidden={!!picked}>
                        <MetricList
                            range={range}
                            {...(timeZone ? { timeZone } : {})}
                            versionOn={(metric) => versionOn(def, metric)}
                            live={dashboard.status === 'published'}
                            onPick={(metric, version) => go({ metric, version })}
                            onAsk={onClose}
                        />
                    </div>
                    {picked && (
                        <ShowMetric
                            key={`${picked.metric.metric} ${picked.version}`}
                            dashboard={dashboard}
                            metric={picked.metric}
                            version={picked.version}
                            range={range}
                            timeZone={timeZone ?? 'UTC'}
                            busy={busy}
                            check={check}
                            refused={
                                refused && (
                                    <div role="alert" className="text-sm">
                                        {refused.checks ? (
                                            <FailingChecks action="save" checks={refused.checks} />
                                        ) : refused.problems ? (
                                            <>
                                                <p>{t('dashboards.add:not-added')}</p>
                                                <Problems problems={refused.problems} />
                                            </>
                                        ) : (
                                            <p>{refused.text}</p>
                                        )}
                                    </div>
                                )
                            }
                            onChoose={() => setRefused(undefined)}
                            onAdd={(block) => void add(block)}
                        />
                    )}
                </>
            )}
        </div>
    );
}

export const AddBlock = onDemand(['dashboards.add'], WordedAddBlock);
