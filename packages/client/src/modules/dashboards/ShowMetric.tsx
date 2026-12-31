import { useEffect, useId, useState, type ReactNode } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { DASHBOARD_RUN_CODES, type DashboardResponse, type UnsavedRunResponse } from '@socio/shared/dashboards/api';
import { readDashboardDefinition, type ReadDefinition } from '@socio/shared/dashboards/definition';
import {
    addMetricBlock,
    onlyBlock,
    type AddedBlock,
    type MetricBlockWords,
    type MetricChoices,
    type MetricShow,
    type WrittenDashboard,
} from '@socio/shared/dashboards/metric-block';
import { blockHasWindow, RANGE_PARAM } from '@socio/shared/dashboards/range';
import type { QueryWindow, SpecProblem } from '@socio/shared/dataset-query/spec';
import type { MetricChoicesResponse, MetricSummary } from '@socio/shared/metrics/api';

import { useErrorText } from '../../i18n/error-text';
import { onDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';

import { DashboardBlocks } from './DashboardBlocks';
import { useProblemLine } from './problem-line';
import './add-block.css';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

/** The most rows a split is added with: more are no answer to read, and a block can't leave the smallest out yet. */
const MOST_ROWS = 50;
/** How long the button, and the list before it, wait to hear whether a save takes the dashboard. */
export const CHECK_WAIT_MS = 5_000;
/** What a save says of a dashboard with no room for the block, in the words of who picks a metric. */
const NO_ROOM: Readonly<Record<string, 'tables' | 'size'>> = { sources_max: 'tables', dashboard_too_large: 'size' };

/** The words a block is written with, in the language of who adds it. */
function useBlockWords(): MetricBlockWords {
    const { t } = useTranslation(['dashboards.add']);
    return {
        range: t('dashboards.add:block.range'),
        time: t('dashboards.add:block.time'),
        share: t('dashboards.add:block.share'),
        overTime: (metric, step) => t(`dashboards.add:block.by-${step}`, { metric }),
        splitBy: (metric, field) => t('dashboards.add:block.split', { metric, field }),
    };
}

type Preview = { run: UnsavedRunResponse; def: ReadDefinition } | { failure: unknown };

export interface ShowMetricProps {
    /** The dashboard whole, as it is edited. */
    dashboard: Pick<DashboardResponse['dashboard'], 'status' | 'definition'>;
    metric: MetricSummary;
    /** The version a block would use. */
    version: number;
    /** The dates the page shows its figures for, and the zone its days are in. */
    range: QueryWindow;
    timeZone: string;
    /** While it is being added. */
    busy: boolean;
    /** What keeps a save from taking the finished dashboard, by the server; nothing where that can't be told. */
    check?: (definition: WrittenDashboard) => Promise<readonly SpecProblem[] | undefined>;
    /** For a dashboard this makes: what else to ask, over the button. */
    making?: ReactNode;
    /** Why it wasn't added, over the button. */
    refused?: ReactNode;
    /** Another way to show it was chosen: what was refused was the one before. */
    onChoose: () => void;
    /** `block`: writes what was chosen onto a dashboard. */
    onAdd: (block: (definition: WrittenDashboard) => AddedBlock) => void;
}

/** What is wrong with a definition, each once. */
export function Problems({ problems }: { problems: readonly SpecProblem[] }) {
    const lines = new Set(problems.map(useProblemLine()));
    return (
        <ul className="list-disc pl-5">
            {[...lines].map((line) => (
                <li key={line}>{line}</li>
            ))}
        </ul>
    );
}

/** One metric: how to show it, how that looks, and the button that adds it. */
function ShowOne({
    dashboard,
    metric,
    version,
    range,
    timeZone,
    busy,
    check,
    making,
    refused,
    onChoose,
    onAdd,
}: ShowMetricProps) {
    const { t } = useTranslation(['dashboards.add', 'dashboards']);
    const errorText = useErrorText(['dashboards', 'metrics', 'dataspace']);
    const words = useBlockWords();
    const [choices, setChoices] = useState<MetricChoices>();
    const [failure, setFailure] = useState<unknown>();
    const [tries, setTries] = useState(0);
    const [show, setShow] = useState<MetricShow>('figure');
    const [previews, setPreviews] = useState<Record<string, Preview>>({});
    /** What the server said of each finished dashboard, by its text. */
    const [checked, setChecked] = useState<Record<string, readonly SpecProblem[]>>({});
    /** The finished dashboard whose answer takes long. */
    const [slow, setSlow] = useState<string>();
    const why = useId();
    const live = dashboard.status === 'published';
    const at = `/metrics/${encodeURIComponent(metric.metric)}/choices?version=${version}`;

    useEffect(() => {
        const ended = new AbortController();
        setFailure(undefined);
        api<MetricChoicesResponse>(at, 'GET', undefined, ended.signal).then(
            (answer) => !ended.signal.aborted && setChoices(answer.choices),
            (error: unknown) => !ended.signal.aborted && setFailure(error),
        );
        return () => ended.abort();
    }, [at, tries]);

    const add = (definition: WrittenDashboard) => addMetricBlock(definition, choices!, show, words, { timeZone });
    const now = choices && add(dashboard.definition as WrittenDashboard);
    const chosen = JSON.stringify(show);
    const alone = now?.ok ? onlyBlock(now.definition, now.block, metric.metric) : undefined;
    // What is asked for tells one preview from another: a change of the dashboard may change it too.
    const body =
        alone && JSON.stringify({ definition: alone, params: alone.parameters ? { [RANGE_PARAM]: range } : {} });
    const has = !!body && body in previews;
    useEffect(() => {
        if (!body || has) {
            return;
        }
        const ended = new AbortController();
        const keep = (preview: Preview) =>
            !ended.signal.aborted && setPreviews((others) => ({ ...others, [body]: preview }));
        api<UnsavedRunResponse>('/dashboards/preview', 'POST', JSON.parse(body), ended.signal).then(
            (run) => {
                const def = readDashboardDefinition(run.definition);
                keep(def ? { run, def } : { failure: undefined });
            },
            (error: unknown) => keep({ failure: error }),
        );
        return () => ended.abort();
    }, [body, has]);

    // How many tables it reads then, and how long it is, only the server knows: asked before the button is there to press.
    const finished = check && now?.ok ? JSON.stringify(now.definition) : undefined;
    const problems = finished === undefined ? undefined : checked[finished];
    const told = finished === undefined || finished in checked;
    useEffect(() => {
        if (!check || finished === undefined || told) {
            return;
        }
        let ended = false;
        // One that takes long holds up nobody, since a save checks too; what it says then still counts.
        const long = setTimeout(() => setSlow(finished), CHECK_WAIT_MS);
        void check(JSON.parse(finished) as WrittenDashboard).then(
            // Where this can't tell, the save does.
            (found = []) => !ended && setChecked((others) => ({ ...others, [finished]: found })),
        );
        return () => {
            ended = true;
            clearTimeout(long);
        };
    }, [check, finished, told]);

    if (failure) {
        return (
            <div role="alert" className="grid justify-items-start gap-2 text-sm">
                <p className="text-destructive">{errorText(failure, t('dashboards.add:error'))}</p>
                <Button variant="outline" size="sm" onClick={() => setTries((n) => n + 1)}>
                    {t('dashboards:page.retry')}
                </Button>
            </div>
        );
    }
    if (!choices || !now) {
        return <Skeleton className="h-40" />;
    }
    if (!now.ok) {
        return <p className="text-sm">{t(`dashboards.add:full.${now.full}`)}</p>;
    }

    const preview = previews[body!];
    /** Asks for this preview anew, whether all of it failed or its block did. */
    const again = () => setPreviews(({ [body!]: _, ...others }) => others);
    const ran = preview && 'run' in preview ? preview : undefined;
    const answer = ran?.run.blocks[now.block];
    const rows = answer?.status === 'ok' ? answer.result : undefined;
    /** More than are read at once can't be sorted either: that answers without rows, and would each time. */
    const unsorted = answer?.status === 'error' && answer.code === DASHBOARD_RUN_CODES.tooManyToSort;
    const tooMany =
        typeof show === 'object' && (unsorted || (!!rows && (rows.truncated || rows.rows.length > MOST_ROWS)));
    /** Whether a split has too many rows is known only once it was read, and whether a save takes it once that was asked. */
    const wait = (typeof show === 'object' && !preview) || !(told || slow === finished);
    const noRoom = problems?.flatMap(({ code }) => NO_ROOM[code ?? ''] ?? [])[0];
    const blocked = tooMany || !!problems?.length;

    const options: Array<{ show: MetricShow; label: string }> = [
        { show: 'figure', label: t('dashboards.add:show.figure') },
        ...(choices.overTime
            ? [
                  { show: 'compared' as const, label: t('dashboards.add:show.compared') },
                  { show: 'time' as const, label: t('dashboards.add:show.time') },
              ]
            : []),
        ...choices.splits.map(({ field, label }) => ({
            show: { split: field },
            label: t('dashboards.add:show.split', { field: label }),
        })),
    ];
    return (
        <>
            {metric.meaning && <p className="text-sm text-muted-foreground">{metric.meaning}</p>}
            <fieldset className="add-block-shows">
                <legend>{t('dashboards.add:show.label')}</legend>
                {options.map((option) => (
                    <label key={JSON.stringify(option.show)}>
                        <input
                            type="radio"
                            name={why}
                            checked={JSON.stringify(option.show) === chosen}
                            onChange={() => {
                                setShow(option.show);
                                onChoose();
                            }}
                        />
                        <span>{option.label}</span>
                    </label>
                ))}
            </fieldset>
            {choices.dates !== 'any' && (
                <p className="text-[13px] text-muted-foreground">
                    {t(choices.dates === 'none' ? 'dashboards.add:dates.none' : 'dashboards.add:dates.to-today')}
                </p>
            )}
            <section aria-label={t('dashboards.add:preview.label')} aria-busy={!preview}>
                <p className="mb-1 text-[13px] text-muted-foreground">{t('dashboards.add:preview.label')}</p>
                <p role="status" className="sr-only">
                    {preview ? t('dashboards.add:preview.ready') : t('dashboards.add:preview.loading')}
                </p>
                {preview && 'failure' in preview ? (
                    <div className="grid justify-items-start gap-2 text-sm">
                        <p className="text-destructive">
                            {errorText(preview.failure, t('dashboards.add:preview.error'))}
                        </p>
                        <Button variant="outline" size="sm" onClick={again}>
                            {t('dashboards:page.retry')}
                        </Button>
                    </div>
                ) : tooMany ? (
                    <p id={why} className="text-sm">
                        {t('dashboards.add:preview.too-many', { max: MOST_ROWS })}
                    </p>
                ) : ran ? (
                    <DashboardBlocks
                        def={ran.def}
                        run={ran.run}
                        canEdit
                        // By the definition it ran: a level without dates is as it is now.
                        dateless={blockHasWindow(ran.def, now.block) ? [] : [now.block]}
                        // None of these blocks has rows that open.
                        open={{}}
                        onOpen={() => undefined}
                        onRetry={again}
                        loadDetail={() => Promise.reject(new Error('Nothing opens in a preview.'))}
                    />
                ) : (
                    <Skeleton className="h-36" />
                )}
            </section>
            {!!problems?.length && (
                <div id={`${why}-save`} role="alert" className="text-sm" data-slot="add-block-blocked">
                    {noRoom ? (
                        <p>{t(`dashboards.add:full.${noRoom}`)}</p>
                    ) : (
                        <>
                            <p>{t('dashboards.add:blocked')}</p>
                            <Problems problems={problems} />
                        </>
                    )}
                </div>
            )}
            {making}
            {refused}
            {!making && (live || now.newRange) && (
                <p className="add-block-notice">
                    {now.newRange && <>{t('dashboards.add:notice.range')} </>}
                    {live && t('dashboards.add:notice.live')}
                </p>
            )}
            <Button
                className="w-full aria-disabled:opacity-50 max-[700px]:h-11"
                disabled={busy || wait}
                aria-disabled={blocked || undefined}
                aria-describedby={problems?.length ? `${why}-save` : tooMany ? why : undefined}
                onClick={() => !blocked && onAdd(add)}
            >
                {making
                    ? t('dashboards.add:start.make')
                    : live
                      ? t('dashboards.add:add-live')
                      : t('dashboards.add:add')}
            </Button>
        </>
    );
}

/** Another metric, or another version of it, is asked about from the start: nothing chosen for one is added of another. */
const WordedShowMetric = (props: ShowMetricProps) => (
    <ShowOne key={`${props.metric.metric} ${props.version}`} {...props} />
);

export const ShowMetric = onDemand(['dashboards.add'], WordedShowMetric);
