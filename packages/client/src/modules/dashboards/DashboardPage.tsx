import { Pencil, Plus, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { Trans, useTranslation } from '@socio/i18n/react';
import { StatusPill, tableRowKey, type ExplainAsked } from '@socio/plugin-ui/blocks';
import {
    DASHBOARD_DATED_LEVELS,
    DASHBOARD_ROUTE_CODES,
    type DashboardDetailResponse,
    type DashboardResponse,
    type DashboardRunResponse,
    type FiguresShown,
    showsUnread,
    unlockedSince,
} from '@socio/shared/dashboards/api';
import { tileCell } from '@socio/shared/dashboards/blocks';
import { readDashboardDefinition, type DashboardDefinition } from '@socio/shared/dashboards/definition';
import type { DashboardCheckResult } from '@socio/shared/dashboards/evaluate';
import {
    isCheckNotNow,
    isNotNow,
    keepAll,
    keepFigures,
    keepOthers,
    keptFigures,
    readAt,
    type ShownRun,
} from '@socio/shared/dashboards/kept';
import { paramQueryKey, paramsFromQuery, paramsToQuery } from '@socio/shared/dashboards/params';
import { checksOtherDates, onlyRangeDiffers, RANGE_PARAM, rangeDays, rangeParam } from '@socio/shared/dashboards/range';
import { datelessBlocks } from '@socio/shared/dashboards/range-lines';
import { comparedDays } from '@socio/shared/dashboards/recorded-notes';
import { blockSource, type ParamValue, type ParamValues } from '@socio/shared/dashboards/resolve';
import { unrecordedOf } from '@socio/shared/dashboards/unrecorded';
import type { SpecResult, SpecRow } from '@socio/shared/dataset-query/result';
import type { QueryWindow } from '@socio/shared/dataset-query/spec';
import { MODULE_IDS } from '@socio/shared/modules';

import { useErrorText } from '../../i18n/error-text';
import { api, ApiError } from '../../lib/api';
import { postWrite, useLiveTopic } from '../../lib/change-channel';
import { LocalTime } from '../../lib/local-time';
import { forgetOnSignOut } from '../../shell/auth-channel';
import { useCrumbTitle } from '../../shell/crumb-title';
import { useFlag } from '../../shell/flags';
import { useShell } from '../../shell/shell-context';
import { WorkspacePage } from '../../views/WorkspacePage';

import { AddBlock } from './AddBlock';
import { DashboardBlocks } from './DashboardBlocks';
import { DashboardMenu } from './DashboardMenu';
import { DateRange } from './DateRange';
import { isTooLongAgo } from './explain-asked';
import { ExplainPanel } from './ExplainPanel';
import { FailingChecks } from './FailingChecks';
import { ago } from './format';
import { KeptLine } from './KeptLine';
import { listPrefsSession, noteOpened } from './list-prefs';
import { LoadFailed } from './LoadFailed';
import { askNewerFigure } from './newer-figure';
import { NewerPartsLine } from './NewerPartsLine';
import { NewerVersions } from './NewerVersions';
import { ParamBar } from './ParamBar';
import { PublishDialog } from './PublishDialog';
import { RangeFailedLine, type RangeFailed } from './RangeFailedLine';
import { send } from './send';
import { UnrecordedMetrics } from './UnrecordedMetrics';
import './dashboards.css';

import { Button } from '@/components/ui/button';
import { DialogReturnFocus } from '@/components/ui/return-focus';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * Each person's pending state saves, per dashboard, in order. Kept outside the page, so a
 * page left and opened again waits for the saves the earlier one queued: an older choice
 * never lands after a newer one.
 *
 * A save is the person's who made it. One still waiting when they sign out, or when the
 * shell shows another person, is never sent (it would go with the next person's cookie),
 * even one chained behind a save that stalled.
 */
const saveQueues = new Map<string, Promise<unknown>>();
/** The person the queue is for, and the queue's generation: dropping it starts a new one. */
let queueFor: string | undefined;
let generation = 0;
function dropSaves(person: string | undefined) {
    generation++;
    saveQueues.clear();
    queueFor = person;
}
forgetOnSignOut(() => dropSaves(undefined));
/** The signed-in person, as the shell shows them: another person drops the queue. */
function signedInAs(person: string) {
    if (queueFor !== person) {
        dropSaves(person);
    }
}
function queueSave(person: string, id: string, save: () => Promise<unknown>) {
    signedInAs(person);
    const queuedIn = generation;
    const key = JSON.stringify([person, id]);
    const next = (saveQueues.get(key) ?? Promise.resolve()).then(() => (queuedIn === generation ? save() : undefined));
    saveQueues.set(key, next);
    void next.then(() => {
        if (saveQueues.get(key) === next) {
            saveQueues.delete(key);
        }
    });
}

/** Whether the person can't read the dashboard any more: signed out, no access, or it (or Dashboards) is gone. */
const lostAccess = (error: unknown) => error instanceof ApiError && [401, 403, 404].includes(error.status);

/** Quick changes of the date range ask only for the last. */
const RANGE_WAIT_MS = 300;

/** Everything on the page that shows figures, so that all of it goes at once (`clear`): nothing else may hold any. */
interface Shown {
    /** The latest run's answer, with the settings it was asked for (`paramsKey`). */
    run?:
        | {
              answer: ShownRun;
              asked: string;
              /** The refresh the person asked for last that ended: its outcome is said, though it reads the same. */
              refresh?: number | undefined;
          }
        | undefined;
    /** A date range whose figures couldn't be read: the page went back to the one it shows. */
    rangeFailed?: RangeFailed | undefined;
    /** The figure whose working is open beside the page. */
    asked?: ExplainAsked | undefined;
    /** The checks that stopped the last publish or share. */
    failing?: { action: 'publish' | 'share'; checks: DashboardCheckResult[] } | undefined;
}

/** How often a page in view asks whether the person may still see it: figures taken back are gone within half a minute. */
export const STILL_SHARED_MS = 25_000;

/**
 * A dashboard: its settings, then its blocks, run as the viewer. A
 * setting kept for the person (`remember: "person"`, the default) is
 * saved to their state; one kept in the link (`url`) is in the address.
 * Open table rows are saved to their state too.
 */
export function DashboardPage({ id }: { id: string }) {
    // Another person in the shell starts over: nothing the one before read is shown, or kept, for them.
    const person = useShell().workspace.user.id;
    return <OpenDashboard key={`${person} ${id}`} id={id} />;
}

function OpenDashboard({ id }: { id: string }) {
    const { t } = useTranslation(['dashboards']);
    const errorText = useErrorText(['dashboards']);
    const [search, setSearch] = useSearchParams();
    const { workspace, refresh } = useShell();
    const person = workspace.user.id;
    const refreshShell = useRef(refresh);
    refreshShell.current = refresh;
    // Another person in the shell: saves still waiting for the one before are dropped.
    useEffect(() => signedInAs(person), [person]);
    const [loaded, setLoaded] = useState<DashboardResponse>();
    const [loadError, setLoadError] = useState<unknown>();
    const [chosen, setChosen] = useState<ParamValues>({});
    const [figures, setShown] = useState<Shown>({});
    const { run: lastRun, rangeFailed, asked, failing } = figures;
    const showing = useRef(figures);
    showing.current = figures;
    const setRun = useCallback(
        (next: Shown['run'] | ((last: Shown['run']) => Shown['run'])) =>
            setShown((current) => ({ ...current, run: typeof next === 'function' ? next(current.run) : next })),
        [],
    );
    const setRangeFailed = useCallback(
        (next: Shown['rangeFailed']) => setShown((current) => ({ ...current, rangeFailed: next })),
        [],
    );
    const setAsked = useCallback((next: Shown['asked']) => setShown((current) => ({ ...current, asked: next })), []);
    const setFailing = useCallback(
        (next: Shown['failing']) => setShown((current) => ({ ...current, failing: next })),
        [],
    );
    const [runError, setRunError] = useState<unknown>();
    const [running, setRunning] = useState(false);
    const [open, setOpen] = useState<Record<string, string[]>>({});
    const [publishing, setPublishing] = useState(false);
    const closeExplain = useCallback(() => setAsked(undefined), [setAsked]);
    const metrics = useFlag('metrics');
    const [adding, setAdding] = useState(false);
    const addButton = useRef<HTMLButtonElement>(null);
    /** The block just added, until the page shows it. */
    const [addedBlock, setAddedBlock] = useState<string>();
    /**
     * Every request that can change or clear the page takes the next number of one counter: a load, a run, a
     * block's run, a question about access. `from` is the number the page was last loaded or cleared at: an
     * answer to anything asked before it changes nothing, whatever it says and however late it comes.
     * `allowed` is the newest that was answered as only who may see the dashboard is. A refusal of anything
     * asked before it may be from before the dashboard was shared again, or not: that is asked once more.
     */
    const asks = useRef({ last: 0, from: 0, allowed: 0 });
    const nextAsk = useCallback(() => ++asks.current.last, []);
    const stands = useCallback((n: number) => n > asks.current.from, []);
    const allowed = useCallback((n: number) => {
        asks.current.allowed = Math.max(asks.current.allowed, n);
    }, []);
    const doubtful = useCallback((n: number) => n < asks.current.allowed, []);
    /** The latest run of the whole page: an older one is dropped, on the same page too. */
    const latest = useRef(0);
    /** The run each block's and check's answer is from: an older one never replaces it. */
    const answeredBy = useRef(new Map<string, number>());
    /** The version of the definition on the page: a run of another is never shown under it. */
    const shownVersion = useRef<number | undefined>(undefined);
    /** What of the definition on the page the person couldn't read the data of when it loaded. */
    const shownLocked = useRef<Pick<DashboardResponse['dashboard'], 'locked'>>({});
    /** The newest answer about what the person can't read the data of, by the number it was asked at. */
    const access = useRef<{ n: number } & Pick<DashboardResponse['dashboard'], 'locked' | 'unread'>>({ n: 0 });
    /** The tables a row of was opened in since the figures were last cleared. */
    const openedIn = useRef(new Set<string>());
    /** Counts the times the figures were cleared: the blocks start over, their opened rows too. */
    const [cleared, setCleared] = useState(0);
    const latestCleared = useRef(cleared);
    /** What the definition was last loaded again for, a run's version or data the person may read by now: once, never in a loop. */
    const reloadedFor = useRef<number | 'access' | undefined>(undefined);
    /** The tables it was loaded again for because their rows open by now, each once until they do. */
    const reloadedRows = useRef(new Set<string>());
    /** Settings already answered by the latest run, after dropping choices it didn't take: no rerun. */
    const answeredKey = useRef<string | undefined>(undefined);
    const personRef = useRef(person);
    personRef.current = person;
    const mounted = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    /** The run being asked for: a newer one, or leaving the page, cancels it, so the server stops reading for it. */
    const asking = useRef<AbortController>(undefined);
    /** Another date range was chosen, and its figures aren't here yet. */
    const awaitingRange = useRef(false);

    /** Takes every figure off the page. Whatever is still out was asked for before, and brings none back. */
    const clear = useCallback(() => {
        asks.current.from = asks.current.last;
        asking.current?.abort();
        answeredBy.current.clear();
        openedIn.current.clear();
        setShown({});
        setRunError(undefined);
        setCleared((latestCleared.current += 1));
    }, []);

    /** Figures never outlive the person's access: the page is as if opened without it. */
    const lose = useCallback(
        (error: unknown) => {
            clear();
            awaitingRange.current = false;
            reloadedFor.current = undefined;
            setLoaded(undefined);
            setLoadError(error);
            setRunError(error);
            setRunning(false);
        },
        [clear],
    );

    /** What the person can't read the data of, as asked at `n`: with a figure of that on the page, all of them go. Tells whether they did. */
    const heard = useCallback(
        (n: number, now: DashboardResponse['dashboard']) => {
            if (n < access.current.n) {
                return false;
            }
            access.current = { n, locked: now.locked ?? [], ...(now.unread ? { unread: now.unread } : {}) };
            const { run, failing, asked: explained } = showing.current;
            const checks = [...(run?.answer.checks ?? []), ...(failing?.checks ?? [])];
            const shows = showsUnread(now, { blocks: run?.answer.blocks, checks, rows: openedIn.current, explained });
            if (shows) {
                clear();
            }
            return shows;
        },
        [clear],
    );
    /** Whether figures asked for at `n` are of data the person was since said not to read. */
    const outdated = useCallback(
        (n: number, of: FiguresShown) => n < access.current.n && showsUnread(access.current, of),
        [],
    );

    const load = useCallback(
        function loadIt() {
            // The person and sign-in the dashboard was opened in: its "Recently viewed" entry is theirs.
            const askedBy = personRef.current;
            const askedIn = listPrefsSession();
            const n = nextAsk();
            api<DashboardResponse>(`/dashboards/${encodeURIComponent(id)}`).then(
                (answer) => {
                    if (!stands(n)) {
                        return;
                    }
                    asks.current.from = n;
                    allowed(n);
                    heard(n, answer.dashboard);
                    // First in the list's "Recently viewed", only while the page is open for the person
                    // who opened it, in the same sign-in: never after a sign-out or under the next person.
                    if (mounted.current && personRef.current === askedBy && listPrefsSession() === askedIn) {
                        noteOpened(askedBy, answer.dashboard.id);
                    }
                    shownVersion.current = answer.dashboard.version;
                    shownLocked.current = answer.dashboard;
                    setLoadError(undefined);
                    setLoaded(answer);
                    setOpen(answer.state?.open ?? {});
                },
                (error: unknown) => {
                    if (!stands(n)) {
                        return;
                    }
                    if (lostAccess(error)) {
                        if (doubtful(n)) {
                            loadIt();
                        } else {
                            lose(error);
                        }
                        return;
                    }
                    // A failed load (the network, the server) isn't an unreadable definition:
                    // the page says so where its figures go, and Refresh tries again.
                    reloadedFor.current = undefined;
                    setLoadError(error);
                    setRunError(error);
                    setRunning(false);
                },
            );
        },
        [allowed, heard, id, lose, nextAsk, doubtful, stands],
    );
    useEffect(load, [load]);
    /** Drops the page when the person may not see the dashboard any more, which only reading it tells. No other failure changes it. */
    const checkShared = useCallback(
        async function check(): Promise<void> {
            const n = nextAsk();
            await api<DashboardResponse>(
                `/dashboards/${encodeURIComponent(id)}`,
                'GET',
                undefined,
                here.current?.signal,
            ).then(
                ({ dashboard }) => {
                    allowed(n);
                    // Of its data, some may have been taken back alone: the page has what is left worked out anew.
                    if (stands(n) && !doubtful(n) && heard(n, dashboard)) {
                        load();
                    }
                },
                (refused: unknown) => {
                    if (!stands(n) || !lostAccess(refused)) {
                        return undefined;
                    }
                    if (doubtful(n)) {
                        return check();
                    }
                    lose(refused);
                    // A session that ended isn't a dashboard taken back: the shell's own read goes to the sign-in page.
                    if (refused instanceof ApiError && refused.status === 401) {
                        void refreshShell.current?.();
                    }
                    return undefined;
                },
            );
        },
        [allowed, heard, id, load, lose, nextAsk, doubtful, stands],
    );
    /** A row or a metric was refused: that one may be gone, or the whole dashboard. */
    const checkAccess = (error: unknown) => {
        if (lostAccess(error)) {
            void checkShared();
        }
    };
    // Nothing tells an open page that its dashboard was unshared or deleted: it asks, while it is in view.
    const isOpen = !!loaded;
    useEffect(() => {
        if (!isOpen) {
            return;
        }
        const timer = setInterval(() => {
            if (document.visibilityState !== 'hidden') {
                void checkShared();
            }
        }, STILL_SHARED_MS);
        return () => clearInterval(timer);
    }, [isOpen, checkShared]);
    // And at once when its tab comes back. One that couldn't be loaded may be there by then.
    useLiveTopic('dashboards', () => (isOpen ? checkShared() : loadError ? load() : undefined));

    const def = useMemo(() => (loaded ? readDashboardDefinition(loaded.dashboard.definition) : undefined), [loaded]);
    // The header's last crumb: the title on the page, nothing while it loads.
    useCrumbTitle(id, def?.title ?? loaded?.dashboard.title ?? '');
    // The link's values (in the shared link format), then this visit's choices;
    // the server fills in the remembered ones and the defaults.
    // A parameter kept in the link that the link leaves out is at its default (the link
    // drops defaults): the run is asked for it, so a value remembered before the
    // definition moved it to the link can't win.
    const linked = useMemo(() => {
        if (!def) {
            return {};
        }
        const defaults = Object.fromEntries(
            (def.parameters ?? []).filter((p) => p.remember === 'url').map((p) => [p.name, p.default as ParamValue]),
        );
        return { ...defaults, ...paramsFromQuery(def, Object.fromEntries(search.entries())) };
    }, [def, search]);
    /** The dates in the link: none while the dashboard's own are shown. */
    const linkedRange = useMemo(
        () =>
            def
                ? (paramsFromQuery(def, Object.fromEntries(search.entries()))[RANGE_PARAM] as QueryWindow | undefined)
                : undefined,
        [def, search],
    );
    // A parameter the definition keeps in the link takes no local choice, even one made
    // before a newer definition moved it there.
    const own = useMemo(
        () =>
            Object.fromEntries(
                Object.entries(chosen).filter(
                    ([name]) => def?.parameters?.find((p) => p.name === name)?.remember !== 'url',
                ),
            ),
        [def, chosen],
    );
    const params = useMemo(() => ({ ...linked, ...own }), [linked, own]);
    const latestChosen = useRef(own);
    latestChosen.current = own;
    const latestLinked = useRef(linked);
    latestLinked.current = linked;
    const paramsKey = JSON.stringify(params);
    // Only a run of the definition and settings on the page is drawn: after a newer
    // definition loads or a setting changes, the older figures wait for their
    // replacement instead of sitting under other labels or settings.
    // Only the date range keeps its older figures meanwhile, under the range they are for.
    const range = def ? rangeParam(def) : undefined;
    const known = lastRun && lastRun.answer.version === loaded?.dashboard.version ? lastRun : undefined;
    const loadingRange =
        !!range && !!known && !runError && onlyRangeDiffers(JSON.parse(known.asked) as ParamValues, params);
    const run = known && (known.asked === paramsKey || loadingRange) ? known.answer : undefined;
    /** The range over the blocks: the one asked for, while its figures load. */
    const rangeAsked = ((loadingRange ? undefined : run?.params[RANGE_PARAM]) ?? params[RANGE_PARAM]) as
        | QueryWindow
        | undefined;
    // A block just added is at the end of the page: the person is taken to it, and again once
    // its figures are there, since the charts above it get their height with theirs.
    useEffect(() => {
        const block = addedBlock && def?.blocks[addedBlock] && document.getElementById(`block-${addedBlock}`);
        if (!block) {
            return;
        }
        if (!block.hasAttribute('tabindex')) {
            block.tabIndex = -1;
            block.focus({ preventScroll: true });
        }
        // Not once they have gone somewhere else.
        if (document.activeElement === block) {
            block.scrollIntoView({ block: 'center' });
        }
        if (run?.blocks[addedBlock] || runError) {
            setAddedBlock(undefined);
        }
    }, [addedBlock, def, run, runError]);

    const lastShown = useRef(lastRun);
    lastShown.current = lastRun;
    /** Until the page is left: what its rows' details are read for. */
    const here = useRef<AbortController>(undefined);
    useEffect(() => {
        const page = (here.current = new AbortController());
        return () => {
            asking.current?.abort();
            page.abort();
        };
    }, [id]);

    /** Puts the settings kept in the link there; `replace`: in place of the entry the person made. */
    const setLinked = (values: ParamValues, replace = false) =>
        setSearch(
            (current) => {
                const next = new URLSearchParams(current);
                for (const p of def?.parameters ?? []) {
                    next.delete(paramQueryKey(p.name));
                }
                // A default value leaves the link: the shared encoder drops it.
                for (const [key, text] of Object.entries(paramsToQuery(def!, values))) {
                    next.set(key, text);
                }
                return next;
            },
            { preventScrollReset: true, replace },
        );
    /** The last run, when `key` asks for the same figures over another date range. */
    const beforeRange = (key: string) => {
        const shown = lastShown.current;
        return range &&
            shown &&
            shown.answer.version === shownVersion.current &&
            onlyRangeDiffers(JSON.parse(shown.asked) as ParamValues, JSON.parse(key) as ParamValues)
            ? shown
            : undefined;
    };
    /** Back to the date range the page's figures are for, in the link too, without running it again. */
    const goBack = (asked: string, failed: RangeFailed) => {
        answeredKey.current = asked;
        setRangeFailed(failed);
        setLinked({ ...linked, [RANGE_PARAM]: (JSON.parse(asked) as ParamValues)[RANGE_PARAM] }, true);
    };
    const latestRange = useRef({ beforeRange, goBack });
    latestRange.current = { beforeRange, goBack };

    const runNow = useCallback(
        function run(fresh: boolean) {
            const n = (latest.current = nextAsk());
            asking.current?.abort();
            const { signal } = (asking.current = new AbortController());
            setRunning(true);
            if (fresh) {
                reloadedRows.current.clear();
            }
            api<DashboardRunResponse>(
                `/dashboards/${encodeURIComponent(id)}/run?${DASHBOARD_DATED_LEVELS}`,
                'POST',
                { params: JSON.parse(paramsKey) as ParamValues, ...(fresh ? { fresh: true } : {}) },
                signal,
            ).then(
                (answer) => {
                    allowed(n);
                    if (n !== latest.current || !stands(n)) {
                        return;
                    }
                    if (outdated(n, answer)) {
                        run(fresh);
                        return;
                    }
                    awaitingRange.current = false;
                    const newer = answer.version !== shownVersion.current;
                    if (newer || unlockedSince(shownLocked.current, answer.blocks)) {
                        const why = newer ? answer.version : 'access';
                        if (reloadedFor.current !== why) {
                            // Someone saved the dashboard since it loaded, or shared its data with the person:
                            // load it again, which runs it again.
                            reloadedFor.current = why;
                            load();
                        } else {
                            // Loading it again didn't bring the version the run used: say so, never loop.
                            setRunError(new Error(t('dashboards:page.run-error')));
                            setRunning(false);
                        }
                        return;
                    }
                    if (reloadedFor.current === 'access') {
                        reloadedFor.current = undefined;
                    }
                    // A choice the run didn't take (a newer definition dropped the option, and the
                    // server fell back to its default) leaves this visit's choices, so the
                    // settings shown are the ones the figures were run with.
                    const refused = Object.keys(latestChosen.current).filter(
                        (name) => JSON.stringify(answer.params[name]) !== JSON.stringify(latestChosen.current[name]),
                    );
                    if (refused.length) {
                        const kept = Object.fromEntries(
                            Object.entries(latestChosen.current).filter(([name]) => !refused.includes(name)),
                        );
                        // The settings once the refused choices leave: already answered by this run.
                        const key = JSON.stringify({ ...latestLinked.current, ...kept });
                        answeredKey.current = key;
                        setChosen(kept);
                        setRun((last) => ({
                            answer: keepFigures(last?.answer, answer),
                            asked: key,
                            refresh: fresh ? n : last?.refresh,
                        }));
                    } else {
                        setRun((last) => ({
                            answer: keepFigures(last?.answer, answer),
                            asked: paramsKey,
                            refresh: fresh ? n : last?.refresh,
                        }));
                    }
                    setRunError(undefined);
                    setRangeFailed(undefined);
                    setRunning(false);
                },
                (error: unknown) => {
                    if (n !== latest.current || !stands(n) || signal.aborted) {
                        return;
                    }
                    if (lostAccess(error) && doubtful(n)) {
                        run(fresh);
                        return;
                    }
                    awaitingRange.current = false;
                    if (lostAccess(error)) {
                        lose(error);
                        return;
                    }
                    const shown = lastShown.current;
                    const before = latestRange.current.beforeRange(paramsKey);
                    if (before) {
                        latestRange.current.goBack(before.asked, {
                            n,
                            wanted: (JSON.parse(paramsKey) as ParamValues)[RANGE_PARAM] as QueryWindow,
                            busy: error instanceof ApiError && error.status === 429,
                        });
                    } else if (
                        error instanceof ApiError &&
                        error.status === 429 &&
                        shown?.asked === paramsKey &&
                        shown.answer.version === shownVersion.current
                    ) {
                        // Asked too often, or too much at once: what shows stays, and says so.
                        setRun({ ...shown, answer: keepAll(shown.answer), ...(fresh ? { refresh: n } : {}) });
                        setRunError(undefined);
                        setRangeFailed(undefined);
                    } else {
                        setRunError(error);
                    }
                    setRunning(false);
                },
            );
        },
        [allowed, id, paramsKey, load, lose, nextAsk, doubtful, outdated, setRangeFailed, setRun, stands, t],
    );
    useEffect(() => {
        if (!def) {
            return;
        }
        if (answeredKey.current === paramsKey) {
            // Dropping refused choices changed the settings to what the latest run answered.
            answeredKey.current = undefined;
            return;
        }
        answeredKey.current = undefined;
        const shown = lastShown.current;
        const back =
            awaitingRange.current && shown?.asked === paramsKey && shown.answer.version === shownVersion.current;
        if (!back && !latestRange.current.beforeRange(paramsKey)) {
            awaitingRange.current = false;
            runNow(false);
            return;
        }
        // The run before is no longer wanted, whatever it answers.
        latest.current = nextAsk();
        asking.current?.abort();
        awaitingRange.current = !back;
        setRunning(!back);
        if (back) {
            // The figures of this range still show.
            setRangeFailed(undefined);
            return;
        }
        const wait = setTimeout(() => runNow(false), RANGE_WAIT_MS);
        return () => clearTimeout(wait);
    }, [def, runNow, paramsKey, nextAsk, setRangeFailed]);

    const saveState = (body: object) => {
        // One save at a time, in order, so the last choice is the one remembered.
        // Remembering is a convenience: a failed save leaves the page as it is.
        const of = run ? `?version=${run.version}` : '';
        queueSave(person, id, () =>
            api(`/dashboards/${encodeURIComponent(id)}/state${of}`, 'PUT', body).catch(() => undefined),
        );
    };
    const change = (name: string, value: ParamValue) => {
        const param = def?.parameters?.find((p) => p.name === name);
        if (param?.remember === 'url') {
            setLinked({ ...linked, [name]: value });
            setChosen((current) => {
                const { [name]: _dropped, ...rest } = current;
                return rest;
            });
            return;
        }
        setChosen((current) => ({ ...current, [name]: value }));
        saveState({ params: { [name]: value } });
    };
    const openRows = (block: string, keys: string[]) => {
        setOpen((current) => ({ ...current, [block]: keys }));
        saveState({ open: { [block]: keys } });
    };
    const loadDetail = async (block: string, row: SpecRow, label: string): Promise<SpecResult> => {
        const parent = run?.blocks[block];
        if (!run || parent?.status !== 'ok') {
            throw new Error(t('dashboards:page.run-error'));
        }
        const shownSince = latest.current;
        const n = nextAsk();
        const answer = await api<DashboardDetailResponse>(
            `/dashboards/${encodeURIComponent(id)}/detail?${DASHBOARD_DATED_LEVELS}`,
            'POST',
            {
                block,
                row: tableRowKey(parent.result, row, label),
                // The settings the shown totals were run with, remembered ones included, and as of then.
                params: run.params,
                at: readAt(run, block),
            },
            here.current?.signal,
        ).catch((error: unknown) => {
            if (isTooLongAgo(error) && shownSince === latest.current) {
                // The totals are too old to open: they are read again, unless they are already, and then the row opens.
                runNow(false);
            }
            checkAccess(error);
            throw error;
        });
        const opened = answer.answer.status === 'ok' && shownLocked.current.locked?.includes(`${block}.detail`);
        if (answer.version !== run.version || opened) {
            // Someone saved the dashboard since its totals ran: load it again (which runs it
            // again) rather than show another version's rows under them. So too when the person
            // may read what the row opens to by now, and what it loaded can't say how to draw it.
            if (!opened || !reloadedRows.current.has(block)) {
                if (opened) {
                    reloadedRows.current.add(block);
                }
                load();
            }
            throw new Error(t('dashboards:page.run-error'));
        }
        if (answer.answer.status !== 'ok') {
            throw new ApiError('', 200, answer.answer.status === 'error' ? answer.answer.code : undefined);
        }
        if (outdated(n, { rows: new Set([block]) })) {
            throw new ApiError('', 200);
        }
        openedIn.current.add(block);
        reloadedRows.current.delete(block);
        return answer.answer.result;
    };
    /** Runs again the blocks that show one query's figures, and leaves the others as they are. */
    const rerunBlock = (block: string) => {
        if (!run || !def) {
            return;
        }
        const sourceOf = (name: string) => blockSource(def as DashboardDefinition, name)?.block;
        const n = latest.current;
        const ranFor = lastRun?.asked;
        const rerun = nextAsk();
        /** Whether this is the newest answer of `key` so far. One that says "not now" leaves room for an older one. */
        const newest = (key: string, answered: boolean) => {
            const of = answeredBy.current;
            const is = rerun >= (of.get(key) ?? 0);
            if (is && answered) {
                of.set(key, rerun);
            }
            return is;
        };
        const source = sourceOf(block);
        const blocks = Object.keys(def.blocks).filter(
            (name) => name === block || (source && sourceOf(name) === source),
        );
        api<DashboardRunResponse>(
            `/dashboards/${encodeURIComponent(id)}/run?${DASHBOARD_DATED_LEVELS}`,
            'POST',
            { params: run.params, blocks, fresh: true },
            here.current?.signal,
        ).then(
            (answer) => {
                allowed(rerun);
                // A run of the whole page since then has these figures too.
                if (
                    n !== latest.current ||
                    !stands(rerun) ||
                    outdated(rerun, answer) ||
                    answer.version !== shownVersion.current
                ) {
                    return;
                }
                const read = Object.entries(answer.blocks).filter(
                    ([name, one]) =>
                        blocks.includes(name) && newest(`block ${name}`, one.status !== 'error' || !isNotNow(one.code)),
                );
                // The checks its figures wait on ran with them, and other blocks show those too.
                const checks = answer.checks.filter((check) => newest(`check ${check.name}`, !isCheckNotNow(check)));
                setRun((current) =>
                    // Another date range's figures may have come first: these aren't for them.
                    current?.asked === ranFor && current
                        ? {
                              ...current,
                              answer: keepOthers(current.answer, {
                                  blocks: Object.fromEntries(read),
                                  checks,
                                  at: answer.at,
                              }),
                          }
                        : current,
                );
            },
            // The page keeps what it shows, while the person may read it; its Refresh asks again.
            (error: unknown) => {
                if (n !== latest.current || !stands(rerun) || !lostAccess(error)) {
                    return;
                }
                if (doubtful(rerun)) {
                    void checkShared();
                } else {
                    lose(error);
                }
            },
        );
    };
    /** The checks that stopped a publish or share asked for when the figures had been cleared `since` times. */
    const stopped = (action: 'publish' | 'share', checks: DashboardCheckResult[], since: number) => {
        if (since !== latestCleared.current || showsUnread(access.current, { checks })) {
            // Their figures are of data that was taken back since: only that it was stopped.
            toast.error(
                t(action === 'publish' ? 'dashboards:failing.publish-unread' : 'dashboards:failing.share-unread'),
            );
        } else {
            setFailing({ action, checks });
        }
    };
    const publish = async (review?: string) => {
        setFailing(undefined);
        const path = `/dashboards/${encodeURIComponent(id)}/publish`;
        const answer = await send<DashboardResponse>(path, 'POST', {
            // The one on screen: when it was saved since, `review` is of another, and nothing goes live.
            baseVersion: loaded?.dashboard.version,
            ...(review === undefined ? {} : { review }),
        });
        if (answer.ok) {
            postWrite(path);
            toast.success(t('dashboards:page.published'));
            load();
        } else if (answer.checks) {
            stopped('publish', answer.checks, cleared);
        } else if (
            'code' in answer.error &&
            (answer.error.code === DASHBOARD_ROUTE_CODES.conflict ||
                answer.error.code === DASHBOARD_ROUTE_CODES.reviewChanged)
        ) {
            // What they looked at isn't what is saved: the newest version, to look at before publishing it.
            toast.error(t('dashboards:move.conflict'));
            load();
        } else {
            toast.error(errorText(answer.error, t('dashboards:page.error')));
        }
    };

    if (loaded && !def) {
        return (
            <WorkspacePage slot="dashboard-page" module={MODULE_IDS.dashboards} title={t('dashboards:title')}>
                <p role="alert" className="text-sm text-destructive">
                    {t('dashboards:page.unreadable')}
                </p>
            </WorkspacePage>
        );
    }
    if (!loaded && loadError) {
        return (
            <WorkspacePage slot="dashboard-page" module={MODULE_IDS.dashboards} title={t('dashboards:title')}>
                <LoadFailed error={loadError} fallback={t('dashboards:page.error')} onRetry={load} />
            </WorkspacePage>
        );
    }
    if (!loaded || !def) {
        return (
            <WorkspacePage slot="dashboard-page" module={MODULE_IDS.dashboards} title={t('dashboards:title')}>
                <Skeleton className="h-40" />
            </WorkspacePage>
        );
    }
    const { dashboard } = loaded;
    const unrecorded = unrecordedOf(dashboard);
    /** What shows from before the last refresh: the header says so and offers to try again, for every block. */
    const older = runError ? undefined : keptFigures(def, run);
    /** Not while the range asked for next loads. */
    const failedRange = loadingRange || runError ? undefined : rangeFailed;
    // The header's pill counts the checks people act on, not the informational ones.
    const checks = (run?.checks ?? []).filter((check) => check.severity !== 'info');
    const checksBlock = Object.entries(def.blocks).find(([, block]) => block.type === 'checks')?.[0];
    return (
        <WorkspacePage
            slot="dashboard-page"
            module={MODULE_IDS.dashboards}
            title={def.title}
            description={
                <>
                    {def.description}{' '}
                    <span className="text-muted-foreground">
                        {run && !older && !failedRange && (
                            <Trans
                                t={t}
                                i18nKey="dashboards:page.updated"
                                components={{ time: <LocalTime value={run.at} format={(at) => ago(at)} /> }}
                            />
                        )}
                        {/* Always there, so a screen reader hears it fill, once for the whole page and again after each refresh. */}
                        <span role="status" data-slot="dashboard-kept">
                            {run && failedRange && (
                                <RangeFailedLine
                                    key={failedRange.n}
                                    failed={failedRange}
                                    shown={run.params[RANGE_PARAM] as QueryWindow}
                                    at={older?.since ?? run.at}
                                />
                            )}
                            {run && older && !failedRange && (
                                <KeptLine key={lastRun?.refresh} at={run.at} older={older} />
                            )}
                        </span>
                        {(older || failedRange) && (
                            <>
                                {' '}
                                <Button
                                    variant="link"
                                    className="h-auto min-h-0 p-0 align-baseline underline"
                                    // Read again, as Refresh does: the server's cache may still have the older figures.
                                    onClick={() =>
                                        failedRange ? change(RANGE_PARAM, failedRange.wanted) : runNow(true)
                                    }
                                    disabled={running}
                                >
                                    {t('dashboards:page.retry')}
                                </Button>
                            </>
                        )}
                    </span>
                </>
            }
            actions={
                <>
                    {checks.length > 0 && (
                        <StatusPill
                            checks={checks}
                            otherDates={checksOtherDates(
                                def,
                                checks.map((check) => check.name),
                                run?.params ?? {},
                            )}
                            {...(checksBlock ? { href: `#block-${checksBlock}` } : {})}
                        />
                    )}
                    <Button
                        variant="outline"
                        // After a failed load, Refresh loads the definition again (which runs it).
                        onClick={() => {
                            setFailing(undefined);
                            if (loadError) {
                                load();
                            } else {
                                runNow(true);
                            }
                        }}
                        disabled={running}
                    >
                        <RefreshCw className={running ? 'animate-spin' : undefined} /> {t('dashboards:page.refresh')}
                    </Button>
                    {dashboard.canEdit && metrics && (
                        <Button ref={addButton} variant="outline" onClick={() => setAdding(true)}>
                            <Plus /> {t('dashboards:page.add')}
                        </Button>
                    )}
                    {dashboard.canEdit && (
                        <Button variant="outline" asChild>
                            <Link to={`/dashboards/${encodeURIComponent(id)}/edit`}>
                                <Pencil /> {t('dashboards:page.edit')}
                            </Link>
                        </Button>
                    )}
                    {dashboard.canPublish && (
                        <PublishButton
                            // With checks or metrics there is something to look over; without, only who will see it.
                            review={!!def.checks?.length || !!dashboard.metrics}
                            id={id}
                            asking={publishing}
                            onAsk={setPublishing}
                            onPublish={publish}
                        />
                    )}
                    <DashboardMenu
                        dashboard={dashboard}
                        onChanged={() => {
                            setFailing(undefined);
                            load();
                        }}
                        onFailing={(checks) => stopped('share', checks, cleared)}
                    />
                </>
            }
        >
            {dashboard.status === 'draft' && (
                <p data-slot="dashboard-draft" className="mb-4 rounded-md border bg-muted/50 px-3 py-2 text-sm">
                    {dashboard.needsMetrics ? t('dashboards:page.draft-metrics') : t('dashboards:page.draft')}
                </p>
            )}
            {/* Its owner looks for Edit; others who may change what is in the Space aren't told each time they open it. */}
            {dashboard.status === 'published' && dashboard.needsMetrics && dashboard.ownerUserId === person && (
                <p data-slot="dashboard-no-edit" className="mb-4 rounded-md border bg-muted/50 px-3 py-2 text-sm">
                    {t('dashboards:page.no-edit-metrics')}
                </p>
            )}
            {/* It says whether the figures are up to date, so it comes with the first of them, and stays while others load. */}
            {(!!lastRun || !!runError) && (
                <UnrecordedMetrics unrecorded={unrecorded} run={runError || older ? undefined : run} />
            )}
            {dashboard.metrics && <NewerVersions dashboardId={id} info={dashboard.metrics} />}
            {Object.entries(dashboard.metrics?.names ?? {}).map(
                ([metric, one]) =>
                    'newerParts' in one && (
                        <NewerPartsLine
                            key={metric}
                            ratio={{ metric, label: one.label }}
                            parts={one.newerParts}
                            className="mb-4 text-sm text-muted-foreground"
                        />
                    ),
            )}
            {failing && <FailingChecks {...failing} />}
            {range && (
                <DateRange
                    param={range}
                    value={rangeAsked!}
                    shown={loadingRange ? (run?.params[RANGE_PARAM] as QueryWindow) : undefined}
                    timeZone={run?.timeZone}
                    onChange={(window) => change(RANGE_PARAM, window)}
                />
            )}
            <ParamBar
                parameters={(def.parameters ?? []).filter((param) => param !== range)}
                values={run ? run.params : { ...lastRun?.answer.params, ...params }}
                onChange={change}
            />
            <DashboardBlocks
                key={cleared}
                def={def}
                {...(run ? { run } : {})}
                {...(runError
                    ? {
                          failed: {
                              message: errorText(runError, t('dashboards:page.run-error')),
                              retry: () => runNow(false),
                          },
                      }
                    : {})}
                {...(older ? {} : { onRetry: () => runNow(false) })}
                loadDetail={loadDetail}
                open={open}
                onOpen={openRows}
                dates={!!range}
                {...(range && run && rangeAsked ? { rangeDays: rangeDays(rangeAsked, run.timeZone) } : {})}
                dateless={datelessBlocks(def, dashboard)}
                canEdit={dashboard.canEdit}
                {...(dashboard.notes?.meanings ? { meanings: dashboard.notes.meanings } : {})}
                {...(run
                    ? {
                          askNewer: (asked, signal) =>
                              askNewerFigure(
                                  id,
                                  { ...asked, params: run.params, at: readAt(run, asked.block) },
                                  signal,
                              ),
                      }
                    : {})}
                {...(dashboard.metrics ? { explain: { metrics: dashboard.metrics, open: setAsked } } : {})}
            />
            {dashboard.canEdit && metrics && (
                <AddBlock
                    dashboardId={id}
                    open={adding}
                    opener={addButton.current}
                    chosenRange={linkedRange}
                    timeZone={run?.timeZone}
                    onClose={() => setAdding(false)}
                    onAdded={(block) => {
                        setAdding(false);
                        setAddedBlock(block);
                        toast.success(t('dashboards:page.added'));
                        load();
                    }}
                />
            )}
            {dashboard.metrics && (
                <ExplainPanel
                    on={{ dashboardId: id }}
                    asked={asked}
                    info={dashboard.metrics}
                    version={run?.version}
                    params={run?.params ?? params}
                    waiting={!run && !runError}
                    shown={(block, metric, row) => {
                        const answer = run?.blocks[block];
                        if (answer?.status !== 'ok') {
                            return undefined;
                        }
                        const { result } = answer;
                        if (row === undefined) {
                            return tileCell(result, metric) ?? null;
                        }
                        const of = def.blocks[block];
                        const label = of?.type === 'table' ? of.label.column : '';
                        const found = result.rows.find((one) => tableRowKey(result, one, label) === row);
                        return found && (found.values[metric] ?? null);
                    }}
                    compared={(block, metric, comparison) => {
                        const answer = run?.blocks[block];
                        if (answer?.status !== 'ok') {
                            return undefined;
                        }
                        const days = comparedDays(answer.result, metric, comparison)?.range;
                        return days && { days, value: tileCell(answer.result, comparison) ?? null };
                    }}
                    readAt={(block) => (run?.blocks[block]?.status === 'ok' ? readAt(run, block) : undefined)}
                    onChanged={rerunBlock}
                    onNewer={load}
                    onRefused={checkAccess}
                    onClose={closeExplain}
                />
            )}
        </WorkspacePage>
    );
}

function PublishButton({
    review,
    id,
    asking,
    onAsk,
    onPublish,
}: {
    review: boolean;
    id: string;
    asking: boolean;
    onAsk: (asking: boolean) => void;
    onPublish: (review: string) => Promise<void>;
}) {
    const { t } = useTranslation(['dashboards']);
    const button = useRef<HTMLButtonElement>(null);
    if (review) {
        return (
            <Button asChild>
                <Link to={`/dashboards/${encodeURIComponent(id)}/review`}>{t('dashboards:page.publish')}</Link>
            </Button>
        );
    }
    return (
        <>
            <Button ref={button} onClick={() => onAsk(true)}>
                {t('dashboards:page.publish')}
            </Button>
            {asking && (
                <DialogReturnFocus value={button.current}>
                    <PublishDialog id={id} onClose={() => onAsk(false)} onPublish={onPublish} />
                </DialogReturnFocus>
            )}
        </>
    );
}
