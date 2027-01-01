/**
 * Metrics: what a number means, defined once for the workspace. Definitions
 * are the shared contract's (`@socio/shared/metrics/definition`); this service
 * decides who sees and changes them, checks every save against the live table
 * as the person saving, and keeps their versions.
 *
 * Who:
 * - A published version is read by whoever reads its data: its dataset, or
 *   both parts of a ratio. Each version is decided on its own, since a new one
 *   may read another dataset.
 * - A draft is seen only by the metric's owner: who made it, or whom an agent
 *   or a socio made it for. They too have to read its data.
 * - Only its owner changes, publishes and archives it, so nobody meets a draft
 *   of someone else's. Agents and socios write their person's drafts, never
 *   what others already see.
 * - Once its owner is no longer an active person, or can't read its data any
 *   more, a workspace admin who reads that data can take it over, a draft of its
 *   next version included: somebody has to be able to correct or archive what
 *   others use.
 * - What someone can't see is answered as what isn't there. One thing can't be
 *   hidden while names are the workspace's: that a name is taken. Its refusal
 *   says nothing else.
 *
 * Versions: a new meaning (`meaningChanged`) is a new version, and a published
 * one never changes its meaning. A wording edit of it is one more save of the
 * same version (`metric_revisions`), so the words before stay in its history.
 *
 * Units: a save records what its figures are in, since a column's settings can
 * change under it. A version whose columns now say something else says so when it
 * is read, and can't be a part of a new ratio; in the new unit it is a new
 * version, never new wording.
 *
 * A draft can be discarded: a version nobody else saw, or a whole metric never
 * published, whose name is then free. Nothing published is ever deleted.
 *
 * Archiving takes a metric out of use, not away: it can't be changed or named
 * by a new ratio, while what names a version of it still reads that version.
 * Its name stays its own, and its owner can restore it.
 */
import { createHash } from 'node:crypto';

import { DataError } from '@socio/foundation/dataspace/data-error';
import { RateLimits } from '@socio/foundation/http/rate-limits';
import type { LevelSamples as KeptSamples } from '@socio/shared/dashboards/level-results';
import { metricChoices } from '@socio/shared/dashboards/metric-block';
import { readsOf } from '@socio/shared/dashboards/metric-refs';
import { versionChanges } from '@socio/shared/dashboards/newer-version';
import { countChanges, type CountChanges } from '@socio/shared/dashboards/recount';
import { addDays, bucketCuts, containsDay, todayIn, windowRange } from '@socio/shared/dataset-query/dates';
import type { SpecColumn, SpecResult, SpecRow } from '@socio/shared/dataset-query/result';
import {
    coded,
    type DateBucket,
    type QuerySpec,
    type QueryWindow,
    type SpecProblem,
    type FigureMeasures,
} from '@socio/shared/dataset-query/spec';
import { viaOf } from '@socio/shared/dataspace/write-via';
import { compareText } from '@socio/shared/locale';
import {
    METRIC_API_LIMITS,
    METRIC_ROUTE_CODES,
    type ArchiveMetricBody,
    type CompareMetricVersionsBody,
    type MetricVersionsCompared,
    type TakeOverMetricBody,
    type CreateMetricBody,
    type DiscardMetricBody,
    type KeepPartsBody,
    type ListMetricsQuery,
    type MetricDashboardsResponse,
    type MetricDiscarded,
    type MetricChoicesResponse,
    type MetricFigure,
    type MetricNewerParts,
    type PublishPartsBody,
    type NewerPart,
    type MetricListItem,
    type MetricListResponse,
    type MetricDataGone,
    type MetricGone,
    type MetricOutline,
    type MetricRemoved,
    type MetricsDataGone,
    type MetricPin,
    type MetricProblem,
    type MetricResponse,
    type MetricRouteCode,
    type MetricSummary,
    type MetricTry,
    type MetricValidation,
    type MetricVersion,
    type MetricWording,
    type MetricWords,
    type PublishMetricBody,
    type QueryMetricBody,
    type SaveMetricBody,
    type TryMetricBody,
    type UnrecordedMetric,
} from '@socio/shared/metrics/api';
import type { CompareDraftResponse } from '@socio/shared/metrics/compare-draft';
import {
    COMPARED_PERIODS,
    type ComparedNewerPart,
    type ComparePartsResponse,
    type PartsComparison,
    type PartsFigure,
} from '@socio/shared/metrics/compare-parts';
import {
    canonicalJson,
    checkMetricDefinition,
    meaningChanged,
    METRICS_SCHEMA,
    readMetricDefinition,
    type MetricDefinition,
    type MetricKind,
} from '@socio/shared/metrics/definition';
import {
    amountsUnchecked,
    dividedFigure,
    figureMeasures,
    readFigure,
    rowCounts,
    type CountedRows,
    type Figure,
} from '@socio/shared/metrics/figure';
import { metricQuery } from '@socio/shared/metrics/query';
import { behindFigure } from '@socio/shared/metrics/rows-behind';
import { noteOfBoth, type MetricSampleState, type SampleNote, type UntriedLevel } from '@socio/shared/metrics/samples';
import type { VersionedMetric } from '@socio/shared/metrics/turtle';
import {
    checkMetricUnits,
    checkRatioParts,
    type AmountUnit,
    type MetricUnit,
    type ResolvedPart,
} from '@socio/shared/metrics/units';

import {
    draftsOnly,
    readerOf,
    writerOf,
    writerReader,
    writerVia,
    type DataReader,
    type DataSpecsShape,
    type DataWriter,
} from '../dataspace/contract.js';
import type { ErdenChecksShape } from '../erden/contract.js';

import { liveProblems } from './checks.js';
import type {
    LevelAsk,
    LevelKept,
    MetricDashboardsShape,
    MetricStanding,
    MetricUse,
    MetricUsesShape,
    PublishPin,
    Recounted,
    UsedMetric,
} from './contract.js';
import {
    MetricMoved,
    type MetricParts,
    type MetricPublish,
    type MetricRepository,
    type StoredMetric,
    type StoredMetricVersion,
    type StoredMetricWithVersions,
} from './domain/repositories.js';
import { formulaKey } from './formula.js';
import { levelHistory, recordingOf, type LevelSamples, type NotedFigure } from './level-history.js';
import { recordedLevels } from './recorded.js';
import { choicesOf, optionsOf, splitsOf } from './splits.js';

/** A refused request, answered as `{ error, code, … }` with `status`. */
export class MetricError extends Error {
    constructor(
        message: string,
        readonly status: 400 | 403 | 404 | 409 | 413 | 429,
        readonly code: MetricRouteCode,
        /** What the answer has beside the message; the numbers its translation names go in `params`. */
        readonly extra: Record<string, unknown> = {},
    ) {
        super(message);
    }
}
const notFound = () => new MetricError('There is no such metric.', 404, METRIC_ROUTE_CODES.notFound);
const tooManySteps = () =>
    new MetricError(
        'This range has too many steps to show them all. Choose a shorter range or longer steps.',
        400,
        METRIC_ROUTE_CODES.tooManySteps,
    );
/** The runner's own refusal of more steps than it fills, with advice for a query and not for this. */
const TOO_MANY_BUCKETS = 'dataspace.spec_too_many_buckets';
const invalid = (problems: MetricProblem[]) =>
    new MetricError('This metric has problems.', 400, METRIC_ROUTE_CODES.invalid, { problems });

export interface MetricsPorts {
    repo: MetricRepository;
    /** What levels were, by night. */
    samples: LevelSamples;
    /** Specs checked, run and described against live tables as a reader (`DataSpecs`). */
    specs: Pick<
        DataSpecsShape,
        | 'datasetGone'
        | 'validate'
        | 'declaredFields'
        | 'fieldKinds'
        | 'sources'
        | 'readsDataset'
        | 'activePeople'
        | 'run'
        | 'dataVersion'
    >;
    /** The version ids published dashboards use, which stay recorded. */
    pinnedVersions: () => Promise<string[]>;
    /** Whether levels are recorded: while anyone has metrics. Without it nothing is said of a level's first night. */
    records?: () => boolean;
    /** Whether an active person is a workspace admin. */
    isAdmin: (userId: string) => boolean;
    /** The workspace's audit: a metric taken over, or removed for good. */
    audit: (entry: {
        actor: string;
        action: 'transfer' | 'delete';
        targetKind: 'metric';
        targetId: string;
        detail: string;
    }) => void;
    /** The workspace's zone, whose days a metric counts. */
    workspaceTimeZone: () => string;
    /**
     * Whether the reader can open a dashboard that uses this published version:
     * they then see what it means without reading its data (`MetricOutline`).
     * Never asked for figures or a definition. Without it, nobody may.
     */
    onDashboard?: (reader: DataReader, use: MetricPin & { versionId: string }) => Promise<boolean>;
    /** The draft dashboards the reader sees that use one of these versions (`MetricDashboardsShape.drafts`). */
    draftDashboards?: MetricDashboardsShape['drafts'];
    /** The dashboards the reader sees that use one of these versions (`MetricDashboardsShape.using`). */
    dashboardsUsing?: MetricDashboardsShape['using'];
    /** What dashboards keep of a metric by its name, dropped with it (`MetricDashboardsShape.forget`). */
    forgetOnDashboards?: MetricDashboardsShape['forget'];
    /** Tells the dashboards that use a metric what it was called, as it goes. */
    keepLabelsOnDashboards?: MetricDashboardsShape['keepLabels'];
    /** Erden's check before drafts go live, for whom it is `on`. */
    erden?: Pick<ErdenChecksShape, 'metrics'> & { on: (userId: string) => boolean };
    now?: () => number;
}

/** One request's reader, with what was already looked up for them. */
interface Access {
    reader: DataReader;
    /** Whether they read a dataset now. */
    reads: (datasetId: string) => boolean;
    find: (name: string) => Promise<StoredMetricWithVersions | undefined>;
    /** The newer version of a ratio's part that they don't take now. */
    kept: (metric: string, part: string) => Promise<number | undefined>;
}

const pinKey = ({ metric, version }: MetricPin) => `${metric}@${version}`;
/** A pin a stored ratio was saved with, and the id of the version it was then; null for none. */
interface SavedPin extends MetricPin {
    id: string | null;
}
/** What a stored version reads: a dataset, or a ratio's two parts. Nothing for one this server can't tell. */
function dataOf(
    version: Pick<StoredMetricVersion, 'definition' | 'parts'> | undefined,
): { dataset: string } | { parts: [SavedPin, SavedPin] } | undefined {
    const def = readMetricDefinition(version?.definition);
    if (def?.kind === 'ratio') {
        const saved = (side: 'numerator' | 'denominator') => ({ ...def[side]!, id: version?.parts?.[side] ?? null });
        return def.numerator && def.denominator ? { parts: [saved('numerator'), saved('denominator')] } : undefined;
    }
    const dataset = (version?.definition as { source?: { dataset?: unknown } } | null)?.source?.dataset;
    return typeof dataset === 'string' ? { dataset } : undefined;
}
const definitionOf = (version: StoredMetricVersion | undefined): MetricDefinition | undefined => {
    const def = readMetricDefinition(version?.definition);
    return def && def.kind !== 'unsupported' ? def : undefined;
};
/** The versions a ratio was saved over, for the parts a change leaves as they are. */
function keptParts(base: StoredMetricVersion, def: MetricDefinition): Partial<MetricParts> {
    const before = definitionOf(base);
    const kept: Partial<MetricParts> = {};
    for (const side of ['numerator', 'denominator'] as const) {
        const [was, is] = [before?.[side], def[side]];
        if (was && is && pinKey(was) === pinKey(is)) {
            kept[side] = base.parts?.[side] ?? null;
        }
    }
    return kept;
}
/** A ratio with these parts at their newer version, on whichever side has an older one. */
const withParts = (def: MetricDefinition, take: readonly NewerPart[]): MetricDefinition => {
    const pinned = (side: 'numerator' | 'denominator') => {
        const pin = def[side]!;
        const newer = take.find(({ metric }) => metric === pin.metric)?.newer ?? 0;
        return { ...pin, version: Math.max(pin.version, newer) };
    };
    return { ...def, numerator: pinned('numerator'), denominator: pinned('denominator') };
};
/** A ratio's part, in the unit it was saved with. */
const resolvedPart = ({
    definition,
    unit,
    standing,
}: Omit<ResolvedPart, 'version'> & { standing: MetricStanding }) => ({
    definition,
    unit,
    version: standing.version,
});
/** What one definition's figure is read by: its query, with the counts of the rows behind its sums. */
function countedQuery(def: MetricDefinition) {
    const query = metricQuery(def);
    const measures = query.measures ?? [];
    const names = new Set(measures.map(({ name }) => name));
    const { counts, ...counted } = rowCounts(measures, def.value!, names, [query.filter, query.source.verified]);
    return { query, measures, counts, counted };
}
/** Whether the amounts a figure lacks couldn't be counted, as an answer says it. */
const uncheckedOf = (counted: CountedRows): Pick<MetricTry, 'amountsUnchecked'> =>
    amountsUnchecked(counted) ? { amountsUnchecked: true } : {};
const isPublished = (version: Pick<StoredMetricVersion, 'publishedAt'>) => version.publishedAt !== null;

/** Whether a version was last saved before its owner took it over without ever having read its data. */
const isUnseen = ({ unseenTo }: Pick<StoredMetric, 'unseenTo'>, { revision }: Pick<StoredMetricVersion, 'revision'>) =>
    unseenTo !== null && revision <= unseenTo;

/** Why an admin could take a metric over, as the audit says it. */
const TAKEN_WHY: Record<'left' | 'unreadable' | 'gone', string> = {
    left: ', who is no longer active',
    unreadable: ', who can’t read its data',
    gone: ', as its data was deleted',
};

/** The reasons a level isn't recorded that don't pass by themselves. */
const LASTING: readonly unknown[] = ['owner_left', 'owner_no_access', 'unit_changed'] satisfies MetricSampleState[];
const unitChanged = () =>
    new MetricError(
        'What a column of this metric holds was changed since this version was saved, so its figures can’t be used until its owner publishes a new version.',
        409,
        METRIC_ROUTE_CODES.unitChanged,
    );

/** A whole number past 2^53 comes as its digits: the nearest number is close enough to look at. */
const asNumber = (value: unknown) => {
    const digits = typeof value === 'string' && /^-?\d+$/.test(value);
    return typeof value === 'number' ? value : digits ? Number(value) : null;
};
/** A figure as it is answered: a number, why there is none, and the amounts it lacks. */
const answeredFigure = ({ value, why, missing }: Figure) => ({
    value: asNumber(value),
    ...(why ? { empty: why } : {}),
    ...(missing ? { missing } : {}),
});
const seriesOf = (steps: ReadonlyArray<NotedFigure & { from: string }>) =>
    steps.map(({ from, figure, note }) => ({ from, ...answeredFigure(figure), ...(note ? { sample: note } : {}) }));

/** The same, each step that the range or today cuts with how many of its days count, by the dashboards' rule. */
const withCuts = (
    series: ReturnType<typeof seriesOf>,
    range: MetricTry['range'],
    bucket: DateBucket | undefined,
    today: string,
): NonNullable<MetricTry['series']> =>
    series.map((step) => {
        const [cut] = (bucket && range && bucketCuts([{ start: step.from.slice(0, 10), range }], bucket, today)) ?? [];
        return cut ? { ...step, cut } : step;
    });

/** A figure asked for: over which days, by which steps, and when. */
interface Asked {
    window: QueryWindow;
    bucket?: DateBucket;
    at: number;
    /** Today, where a level's past is asked for: it comes from its samples. */
    past?: string;
    /** The request: when it is abandoned, what is read for it stops. */
    signal?: AbortSignal;
    /** The zone its days are in; the workspace's when absent. */
    timeZone?: string;
}
/** A definition that reads a table, and the pin of a ratio that names it. */
interface Reading {
    definition: MetricDefinition;
    pin?: MetricPin;
    /** The published version it is, which its samples go by. */
    versionId?: string;
}

/** What one definition counted, whole and by its steps. */
interface Counted extends Pick<MetricTry, 'parts' | 'range'> {
    whole: Figure;
    note?: SampleNote;
    unchecked: Pick<MetricTry, 'amountsUnchecked'>;
    steps?: Array<NotedFigure & { from: string }>;
}

/** What a ratio's parts leave out, by the definitions counted. */
const leftOutOfParts = (reads: readonly Reading[]): Pick<MetricTry, 'partsLeaveOut'> => {
    const partsLeaveOut = reads.flatMap(({ pin, definition: { exclude } }) =>
        pin && exclude?.length
            ? [{ metric: pin.metric, version: pin.version, leavesOut: exclude.map(({ label }) => label) }]
            : [],
    );
    return partsLeaveOut.length ? { partsLeaveOut } : {};
};

/** What a measure's column holds: its field's unit as it is declared now. */
const columnUnit = (column: SpecColumn | undefined): AmountUnit =>
    column?.kind === 'currency' && column.currency
        ? { unit: 'money', currency: column.currency, minorUnits: !!column.minorUnits }
        : { unit: column?.kind === 'percent' ? 'percent' : 'number' };

/** Whether a balance is in it, whose data only says what it is now. */
const hasLevel = (reads: readonly Reading[]) => reads.some(({ definition }) => definition.kind === 'balance');

/** What a check is for, beyond the definition itself. */
interface CheckFor {
    /** The metric it changes. */
    of?: string;
    /** Only its wording changes: it may keep parts archived since. */
    wording?: boolean;
    /** Nothing is saved: its name and formula may be another's. */
    trying?: boolean;
    /** The drafts published with it (`pinKey`): it is going live, so its parts have to be too. */
    publishing?: ReadonlySet<string>;
    /** The versions a ratio's parts have to be, where it was saved over them already; any other is gone. */
    parts?: Partial<MetricParts>;
}

const wordsOf = ({ name, ownerUserId }: StoredMetric, { version, definition }: StoredMetricVersion): MetricWords => {
    const def = readMetricDefinition(definition);
    return { metric: name, version, label: def?.label ?? name, meaning: def?.meaning ?? '', ownerUserId };
};

/** A definition checked: its problems, or its unit and, for a ratio, the versions its parts are. */
interface Checked {
    problems: SpecProblem[];
    unit?: MetricUnit;
    parts?: MetricParts;
}

/** Which metric of its name one is, once published: by its first version's id, which no other ever has and no answer names. */
const identityOf = ({ versions }: Pick<StoredMetricWithVersions, 'versions'>) => {
    const id = versions.findLast(isPublished)?.id;
    return id ? createHash('sha256').update(id).digest('base64url') : undefined;
};
/**
 * Whether a request to change one whose data was deleted means this one. An owner's revisions go on past every
 * one they knew of the name; an admin's may be of another person's before, so they say which.
 */
const isMeant = (metric: StoredMetricWithVersions, userId: string, id: string | undefined) =>
    id === undefined ? metric.ownerUserId === userId : id === identityOf(metric);

/** Where a metric stands among those to pick from: what can be added first, then by label; a name settles a tie. */
type PickPlace = Pick<MetricListItem, 'metric' | 'label'> & { cannotAdd?: unknown };
const byPick = (a: PickPlace, b: PickPlace) =>
    Number(!!a.cannotAdd) - Number(!!b.cannotAdd) || compareText(a.label, b.label) || (a.metric < b.metric ? -1 : 1);

/** A page of metrics to pick from. `after` is a place, not a metric, so one that went meanwhile loses nothing. */
function pickPage(all: MetricListItem[], most: number, after?: string): Pick<MetricListResponse, 'metrics' | 'next'> {
    const [, last, metric = '', label = ''] = /^([01]):([^:]*):(.*)$/s.exec(after ?? '') ?? [];
    const place = { metric, label, cannotAdd: last === '1' };
    const left = all
        .filter((item) => last === undefined || (item.metric !== metric && byPick(item, place) > 0))
        .sort(byPick);
    const metrics = left.slice(0, most);
    const end = metrics.at(-1);
    return {
        metrics,
        ...(end && left.length > most ? { next: `${end.cannotAdd ? 1 : 0}:${end.metric}:${end.label}` } : {}),
    };
}

/** The person themselves, not an agent, a socio or a plugin of theirs. */
const isPerson = (reader: DataReader) => reader.kind === 'user' && !reader.agent && reader.plugin === undefined;
export class Metrics implements MetricUsesShape {
    private now: () => number;
    private validations = new RateLimits(METRIC_API_LIMITS.validationsPerMinute, 60_000);

    constructor(private ports: MetricsPorts) {
        this.now = ports.now ?? (() => Date.now());
    }

    // Access -------------------------------------------------------------------

    private access(who: string | DataReader, known: readonly StoredMetricWithVersions[] = []): Access {
        const reader = readerOf(who);
        const found = new Map<string, Promise<StoredMetricWithVersions | undefined>>(
            known.map((metric) => [metric.name, Promise.resolve(metric)]),
        );
        const find = (name: string) => {
            const metric = found.get(name) ?? this.ports.repo.get(name);
            found.set(name, metric);
            return metric;
        };
        let parts: ReturnType<MetricRepository['keptParts']> | undefined;
        const kept = async (metric: string, part: string) =>
            (await (parts ??= this.ports.repo.keptParts(reader.userId))).find(
                (one) => one.metric === metric && one.part === part,
            )?.version;
        return { reader, reads: this.reads(reader), find, kept };
    }

    /**
     * The version a pin means. A name and a number can be used again once a draft
     * is discarded, so where the `id` it was then is known, another one that has
     * them now is no more there than none.
     */
    private async pinned(access: Access, pin: MetricPin, id?: string | null) {
        const metric = await access.find(pin.metric);
        const version = metric?.versions.find((v) => v.version === pin.version);
        return metric && version && (id === undefined || (id !== null && id === version.id))
            ? { metric, version }
            : undefined;
    }

    /** The datasets a reader reads now: a person's, or what both they and their socio or plugin reach. */
    private reads(reader: DataReader): Access['reads'] {
        if (reader.kind === 'user' && reader.plugin === undefined) {
            const known = new Map<string, boolean>();
            return (id) => {
                const reads = known.get(id) ?? this.ports.specs.readsDataset(reader.userId, id);
                known.set(id, reads);
                return reads;
            };
        }
        let reached: Set<string> | undefined;
        return (id) => (reached ??= new Set(this.ports.specs.sources(reader).map((source) => source.id))).has(id);
    }

    /** Whether the reader sees a version by its data: what a figure, a ratio over it and a new metric like it need. */
    private async sees(
        access: Access,
        metric: StoredMetric,
        version: StoredMetricVersion,
        { goneParts = false }: { goneParts?: boolean } = {},
    ): Promise<boolean> {
        if (!isPublished(version) && access.reader.userId !== metric.ownerUserId) {
            return false;
        }
        const data = dataOf(version);
        if (!data || 'dataset' in data) {
            return !!data && access.reads(data.dataset);
        }
        for (const pin of data.parts) {
            const part = await this.pinned(access, pin, pin.id);
            // Someone else's draft under the same name is no more there for this person than none.
            const there = part && (isPublished(part.version) || part.metric.ownerUserId === access.reader.userId);
            if (!there && goneParts && !(part === undefined && (await this.partRemoved(pin)))) {
                continue;
            }
            const under = dataOf(part?.version);
            // A ratio's parts read a dataset: one that doesn't isn't followed further.
            if (!under || 'parts' in under || !(await this.sees(access, part!.metric, part!.version))) {
                return false;
            }
        }
        return true;
    }

    /** A metric with the versions the reader sees, by their data or on a dashboard, else a 404. */
    private async visible(access: Access, name: string) {
        const { reader } = access;
        const metric = await access.find(name);
        const versions: StoredMetricVersion[] = [];
        const owner = metric?.ownerUserId === reader.userId;
        for (const version of metric?.versions ?? []) {
            // A ratio that lost a part stays its owner's to correct, discard or archive.
            if (
                (!(owner && isUnseen(metric, version)) &&
                    (await this.sees(access, metric!, version, { goneParts: owner }))) ||
                (isPublished(version) &&
                    version.id &&
                    (await this.ports.onDashboard?.(reader, {
                        metric: name,
                        version: version.version,
                        versionId: version.id,
                    })))
            ) {
                versions.push(version);
            }
        }
        if (!metric || !versions.length) {
            throw notFound();
        }
        return { ...metric, versions };
    }

    /** A metric with the versions the reader may read the definition of, else a 404: by their data, or as its owner. */
    private async readable(access: Access, name: string) {
        const metric = await this.visible(access, name);
        const { userId } = access.reader;
        const owner = metric.ownerUserId === userId;
        const versions: StoredMetricVersion[] = [];
        for (const version of metric.versions) {
            if (owner ? !isUnseen(metric, version) : await this.sees(access, metric, version)) {
                versions.push(version);
            }
        }
        if (!versions.length) {
            throw notFound();
        }
        return { ...metric, versions };
    }

    /** Whether nothing can be counted by a version any more: its dataset was deleted, or a part's of a ratio. */
    private async versionGone(access: Access, version: StoredMetricVersion): Promise<boolean> {
        const data = dataOf(version);
        if (!data || 'dataset' in data) {
            return !!data && this.ports.specs.datasetGone(data.dataset);
        }
        for (const pin of data.parts) {
            const part = await this.pinned(access, pin, pin.id);
            // One that is only missing was a draft someone discarded, over data that is there.
            if (part ? await this.versionGone(access, part.version) : await this.partRemoved(pin)) {
                return true;
            }
        }
        return false;
    }

    /** Whether a part that isn't there, removed, discarded or in other hands since, counted data that was deleted. */
    private async partRemoved({ id }: SavedPin) {
        const lost = id === null ? undefined : await this.ports.repo.lostVersion(id);
        return !!lost && (lost.datasetId === null || this.ports.specs.datasetGone(lost.datasetId));
    }

    /**
     * A metric whose data was deleted, every version's, for who may clear it up
     * themselves: its owner, and an admin of a published one, whether or not
     * they ever read its data. So what they are told is `goneTo`'s to say, never a definition.
     */
    private async dataGone(access: Access, name: string): Promise<StoredMetricWithVersions | undefined> {
        const { reader } = access;
        if (!isPerson(reader)) {
            return undefined;
        }
        const metric = await access.find(name);
        const theirs =
            metric?.ownerUserId === reader.userId ||
            (metric?.versions.some(isPublished) && this.ports.isAdmin(reader.userId));
        if (!metric || !theirs || !metric.versions.length) {
            return undefined;
        }
        for (const version of metric.versions) {
            if (!(await this.versionGone(access, version))) {
                return undefined;
            }
        }
        return metric;
    }

    /** What its owner or an admin is told of one, and may do. */
    private goneTo(
        userId: string,
        { name, ownerUserId, revision, archivedAt, versions }: StoredMetricWithVersions,
        pinned: ReadonlySet<string | null>,
    ): MetricDataGone {
        const id = identityOf({ versions });
        const published = versions.some(isPublished);
        const archived = archivedAt !== null;
        return {
            metric: name,
            ownerUserId,
            revision,
            ...(id === undefined ? {} : { id }),
            version: versions[0]!.version,
            status: published ? 'published' : 'draft',
            ...(archived ? { archivedAt } : {}),
            ...(versions.some(({ id }) => id !== null && pinned.has(id)) ? { onDashboards: true as const } : {}),
            ...(archived ? {} : { canArchive: true as const }),
            ...(ownerUserId === userId || archived ? {} : { canTakeOver: true as const }),
            ...(archived || !published ? { canRemove: true as const } : {}),
        };
    }

    /** `GET /metrics/data-gone`: those of the person's, and for an admin everyone's published ones, by name. */
    async withoutData(userId: string): Promise<MetricsDataGone> {
        const all = await this.ports.repo.all();
        const access = this.access(userId, all);
        const gone: StoredMetricWithVersions[] = [];
        for (const { name } of all) {
            const metric = await this.dataGone(access, name);
            if (metric) {
                gone.push(metric);
            }
        }
        const pinned = new Set(gone.length ? await this.ports.pinnedVersions() : []);
        return { schema: METRICS_SCHEMA, metrics: gone.map((metric) => this.goneTo(userId, metric, pinned)) };
    }

    /**
     * One the reader's person may change, at the revision they saw. A version whose data was deleted is
     * still its owner's to save over other data or to discard, or its draft would stand in the way for good.
     */
    private async editable(reader: DataReader, name: string, baseRevision?: number) {
        const access = this.access(reader);
        let metric = (await this.dataGone(access, name)) ?? (await this.visible(access, name));
        if (metric.ownerUserId === reader.userId && isPerson(reader)) {
            const { versions } = (await access.find(name))!;
            const seen = new Set(metric.versions);
            const theirs = [];
            for (const version of versions) {
                if (seen.has(version) || (await this.versionGone(access, version))) {
                    theirs.push(version);
                }
            }
            metric = { ...metric, versions: theirs };
        }
        if (metric.ownerUserId !== reader.userId) {
            throw new MetricError('Only its owner can change this metric.', 403, METRIC_ROUTE_CODES.forbidden);
        }
        if (baseRevision !== undefined && metric.revision !== baseRevision) {
            throw await this.conflict(reader, name);
        }
        return metric;
    }

    private async conflict(reader: DataReader, name: string) {
        const current = await this.read(reader, name).then(
            ({ metric }) => metric,
            async (error: unknown) => {
                // Nothing beside it for who is still told of one whose data was deleted; a 404 for anyone else.
                if (await this.dataGone(this.access(reader), name)) {
                    return undefined;
                }
                throw error;
            },
        );
        return new MetricError(
            'Someone changed this metric since you opened it. Read it again, then make your change.',
            409,
            METRIC_ROUTE_CODES.conflict,
            current ? { current } : {},
        );
    }

    // Reads --------------------------------------------------------------------

    /**
     * The metrics the reader sees by their data, by name, each described by
     * its newest published version, else their draft. What they can't see is
     * left out before anything is counted, so neither the page nor `next`
     * tells of it. A dashboard's definitions are read one at a time, not listed.
     */
    async list(who: string | DataReader, query: ListMetricsQuery = {}): Promise<MetricListResponse> {
        const all = await this.ports.repo.all();
        const access = this.access(who, all);
        const words = (query.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
        const { pick } = query;
        const byLabel = !!pick || query.sort === 'label';
        const after = byLabel ? undefined : query.after?.toLowerCase();
        const most = query.limit ?? METRIC_API_LIMITS.listed;
        const metrics: MetricListItem[] = [];
        // A list's definitions are without their measures, which say what a unit is.
        const whole = this.access(who);
        for (const metric of all) {
            const name = metric.name.toLowerCase();
            if (
                (after !== undefined && name <= after) ||
                (metric.archivedAt !== null) !== (query.archived === 'true')
            ) {
                continue;
            }
            const versions: StoredMetricVersion[] = [];
            for (const version of metric.versions) {
                if (
                    await this.sees(access, metric, version, { goneParts: metric.ownerUserId === access.reader.userId })
                ) {
                    versions.push(version);
                }
            }
            const shown = versions.find(isPublished) ?? versions[0];
            if (
                !shown ||
                (query.dataset !== undefined && !(await this.datasets(access, shown)).includes(query.dataset))
            ) {
                continue;
            }
            const item = await this.summary(access, { ...metric, versions }, shown);
            const text = `${item.metric} ${item.label} ${item.meaning}`.toLowerCase();
            if (
                (query.kind !== undefined && item.kind !== query.kind) ||
                (query.basis !== undefined && item.basis !== query.basis) ||
                !words.every((word) => text.includes(word))
            ) {
                continue;
            }
            if (pick) {
                const cannotAdd =
                    pick === 'published' && item.status === 'draft'
                        ? 'draft'
                        : (await this.unitChangedOf(whole, metric.name, shown.version))
                          ? 'unit_changed'
                          : undefined;
                metrics.push({ ...item, ...(cannotAdd ? { cannotAdd } : {}) });
                continue;
            }
            if (!byLabel && metrics.length === most) {
                return { schema: METRICS_SCHEMA, metrics, next: metrics.at(-1)!.metric };
            }
            metrics.push(item);
        }
        return { schema: METRICS_SCHEMA, ...(byLabel ? pickPage(metrics, most, query.after) : { metrics }) };
    }

    /** `MetricUsesShape.over`. */
    async over(reader: DataReader, dataset: string) {
        const found: Array<Pick<MetricListItem, 'metric' | 'label'>> = [];
        for (const archived of ['false', 'true'] as const) {
            let after: string | undefined;
            do {
                const page = await this.list(reader, { dataset, archived, ...(after ? { after } : {}) });
                found.push(...page.metrics.map(({ metric, label }) => ({ metric, label })));
                after = page.next;
            } while (after);
        }
        return found.sort((a, b) => a.label.localeCompare(b.label) || a.metric.localeCompare(b.metric));
    }

    /** The datasets a version the reader sees reads, a ratio's through its parts. */
    private async datasets(access: Access, version: StoredMetricVersion): Promise<string[]> {
        const data = dataOf(version);
        if (!data || 'dataset' in data) {
            return data ? [data.dataset] : [];
        }
        const parts = await Promise.all(
            data.parts.map(async (pin) => {
                const part = await this.pinned(access, pin, pin.id);
                return part && (await this.sees(access, part.metric, part.version))
                    ? this.datasets(access, part.version)
                    : [];
            }),
        );
        return parts.flat();
    }

    /** What a version's figures would be in now, from the columns it reads; null when they no longer fit it. */
    private async unitNow(access: Access, version: StoredMetricVersion): Promise<MetricUnit | null> {
        const def = definitionOf(version);
        if (def?.kind !== 'ratio') {
            const source = def?.source;
            if (!def || !source || !('dataset' in source)) {
                return null;
            }
            const fields = this.ports.specs.declaredFields(access.reader, source.dataset, source.table);
            const checked = checkMetricUnits(def, fields);
            return checked.ok ? checked.unit : null;
        }
        const parts: { numerator?: ResolvedPart; denominator?: ResolvedPart } = {};
        for (const side of ['numerator', 'denominator'] as const) {
            const pin = def[side]!;
            const part = await this.pinned(access, pin, version.parts?.[side] ?? null);
            const definition = definitionOf(part?.version);
            const unit = definition && definition.kind !== 'ratio' && (await this.unitNow(access, part!.version));
            if (!unit) {
                return null;
            }
            parts[side] = { definition, version: pin.version, unit };
        }
        const checked = checkRatioParts(def, parts);
        return checked.ok ? checked.unit : null;
    }

    /** Whether a version a reader sees by its data still counts in the unit it was saved with, a ratio's parts too. */
    private async unitChange(
        access: Access,
        version: StoredMetricVersion,
    ): Promise<{ now: MetricUnit | null } | undefined> {
        const now = await this.unitNow(access, version);
        if (canonicalJson(now) !== canonicalJson(version.unit)) {
            return { now };
        }
        const data = dataOf(version);
        for (const pin of data && 'parts' in data ? data.parts : []) {
            const part = await this.pinned(access, pin, pin.id);
            // A percentage of amounts that no longer mean what they did is still a percentage.
            if (part && (await this.unitChange(access, part.version))) {
                return { now };
            }
        }
        return undefined;
    }

    /** The unit a draft would be published in, as `check` finds it; none while a published part no longer has its own. */
    private async unitLive(access: Access, version: StoredMetricVersion): Promise<MetricUnit | undefined> {
        const data = dataOf(version);
        for (const pin of data && 'parts' in data ? data.parts : []) {
            const part = await this.pinned(access, pin, pin.id);
            if (part && isPublished(part.version) && (await this.unitChange(access, part.version))) {
                return undefined;
            }
        }
        return (await this.unitNow(access, version)) ?? undefined;
    }

    /** Whether the figures of a listed version are in another unit now, by its definition as it is stored. */
    private async unitChangedOf(access: Access, name: string, version: number) {
        const stored = (await access.find(name))?.versions.find((v) => v.version === version);
        return !!stored && !!(await this.unitChange(access, stored));
    }

    /** Whether a version's own unit isn't what it was saved with any more. */
    private async unitMoved(access: Access, version: StoredMetricVersion) {
        return canonicalJson(await this.unitNow(access, version)) !== canonicalJson(version.unit);
    }

    /** `read`, or for a version the reader only sees on a dashboard, what it means. */
    async open(who: string | DataReader, name: string, version?: number): Promise<MetricResponse | MetricOutline> {
        try {
            return await this.read(who, name, version);
        } catch (error) {
            if (!(error instanceof MetricError) || error.code !== METRIC_ROUTE_CODES.notFound) {
                throw error;
            }
        }
        const access = this.access(who);
        const metric = await this.visible(access, name);
        const shown = metric.versions.find((v) => (version === undefined ? isPublished(v) : v.version === version));
        if (!shown) {
            throw notFound();
        }
        // Not what a ratio divides: that is how it is worked out, and may be metrics the reader never sees.
        return { schema: METRICS_SCHEMA, outline: wordsOf(metric, shown) };
    }

    /** The dashboards the reader can open that use the metric, each with the version it shows. */
    async dashboards(who: string | DataReader, name: string): Promise<MetricDashboardsResponse> {
        const access = this.access(who);
        // Who is told of one whose data was deleted, too: they decide whether it goes for good.
        const seen = (await this.dataGone(access, name)) ?? (await this.visible(access, name));
        // Over any version: one the reader doesn't see otherwise is no secret on a dashboard they open. By their ids:
        // what used another metric of the name, since removed, isn't over this one.
        const metric = (await access.find(seen.name))!;
        const stored = metric.versions;
        const versions = new Map(stored.flatMap(({ id, version }) => (id === null ? [] : [[id, version]])));
        const using = (await this.ports.dashboardsUsing?.(access.reader, [...versions.keys()])) ?? [];
        const until = new Map<number, { countedUntil: number; newest: number; changes?: CountChanges }>();
        for (const number of new Set(using.map(({ versionId }) => versions.get(versionId)!))) {
            const version = stored.find((one) => one.version === number)!;
            // Whoever can't read the one it shows sees no figure there to wonder about.
            const told =
                (await this.sees(access, metric, version)) && (await this.recounted(access, { metric, version }));
            if (told && told.until !== undefined) {
                const { changes, version: newest } = told.recounted!;
                until.set(number, { countedUntil: told.until, newest, ...(changes ? { changes } : {}) });
            }
        }
        return {
            schema: METRICS_SCHEMA,
            dashboards: using.map(({ versionId, ...use }) => {
                const version = versions.get(versionId)!;
                return { ...use, version, ...until.get(version) };
            }),
        };
    }

    /** One whose data was deleted, as its owner or an admin sees it; nothing for any other metric or person. */
    async openGone(userId: string, name: string): Promise<MetricGone | undefined> {
        const metric = await this.dataGone(this.access(userId), name);
        if (!metric) {
            return undefined;
        }
        const shown = metric.versions.find(isPublished) ?? metric.versions[0]!;
        const wrote = metric.ownerUserId === userId && shown.savedBy === userId && !isUnseen(metric, shown);
        return {
            schema: METRICS_SCHEMA,
            dataGone: {
                ...this.goneTo(userId, metric, new Set(await this.ports.pinnedVersions())),
                ...(wrote ? { definition: shown.definition } : {}),
            },
        };
    }

    /** A metric with the versions the reader reads, described by `version` or the newest published one, else the draft. */
    async read(who: string | DataReader, name: string, version?: number): Promise<MetricResponse> {
        const access = this.access(who);
        const { reader } = access;
        const metric = await this.readable(access, name);
        const shown =
            version === undefined
                ? (metric.versions.find(isPublished) ?? metric.versions[0]!)
                : metric.versions.find((v) => v.version === version);
        if (!shown) {
            throw notFound();
        }
        // Others see a published version from the save it was published with: its drafts stay its owner's.
        const from =
            reader.userId === metric.ownerUserId ? (metric.unseenTo ?? -1) + 1 : (shown.publishedRevision ?? 0);
        const saves = await this.ports.repo.wordings(name, shown.version, from, METRIC_API_LIMITS.wordings);
        // Of a save by an owner before over data its owner now doesn't read, or that was deleted since, they aren't told.
        const wordings: typeof saves = [];
        for (const save of saves) {
            if (save.savedBy === reader.userId || (await this.sees(access, metric, { ...shown, ...save }))) {
                wordings.push(save);
            }
        }
        const unitChanged = (await this.sees(access, metric, shown)) && (await this.unitChange(access, shown));
        const recording = await this.recording(reader, metric, shown);
        return {
            schema: METRICS_SCHEMA,
            metric: {
                ...(await this.summary(access, metric, shown)),
                definition: shown.definition,
                ...(unitChanged ? { unitChanged } : {}),
                ...(recording ? { recording } : {}),
            },
            wordings: wordings.map(({ label, meaning, savedAt, savedBy, savedVia }): MetricWording => {
                const via = viaOf(savedVia);
                return {
                    label: typeof label === 'string' ? label : name,
                    meaning: typeof meaning === 'string' ? meaning : '',
                    savedAt,
                    savedBy,
                    ...(via ? { via } : {}),
                };
            }),
            versions: metric.versions.map((v): MetricVersion => {
                const via = viaOf(v.savedVia);
                return {
                    version: v.version,
                    status: isPublished(v) ? 'published' : 'draft',
                    savedAt: v.savedAt,
                    savedBy: v.savedBy,
                    ...(via ? { via } : {}),
                    ...(isPublished(v) ? { publishedAt: v.publishedAt!, publishedBy: v.publishedBy! } : {}),
                };
            }),
        };
    }

    /** Whether a level is still recorded, for its owner and admins, of the version that has to be. */
    private async recording(
        reader: DataReader,
        metric: StoredMetric & { versions: StoredMetricVersion[] },
        shown: StoredMetricVersion,
    ) {
        const told = reader.userId === metric.ownerUserId || this.ports.isAdmin(reader.userId);
        const newest = (await this.ports.repo.get(metric.name))?.versions.find(isPublished);
        if (!told || metric.archivedAt !== null || !shown.id || shown.id !== newest?.id) {
            return undefined;
        }
        return definitionOf(shown)?.kind === 'balance'
            ? recordingOf(this.ports.samples, shown.id, todayIn(this.ports.workspaceTimeZone(), this.now()))
            : undefined;
    }

    /** `MetricUsesShape.unrecorded`. One night that failed isn't told: the next may go well. */
    async unrecorded(userId: string, versions: readonly MetricStanding[]): Promise<UnrecordedMetric[]> {
        const admin = this.ports.isAdmin(userId);
        const theirs = new Map(
            versions.flatMap((v) => (admin || v.ownerUserId === userId ? [[v.versionId, v.metric] as const] : [])),
        );
        const today = todayIn(this.ports.workspaceTimeZone(), this.now());
        const found = await Promise.all(
            [...theirs].map(async ([versionId, name]) => {
                const def = definitionOf(
                    (await this.ports.repo.get(name))?.versions.find(({ id }) => id === versionId),
                );
                if (def?.kind !== 'balance') {
                    return [];
                }
                const { stopped } = await recordingOf(this.ports.samples, versionId, today);
                const told = stopped && (LASTING.includes(stopped.why) || stopped.since < addDays(today, -1));
                return told ? [{ versionId, metric: name, label: def.label, ...stopped }] : [];
            }),
        );
        const stopped = found.flat().sort((a, b) => a.since.localeCompare(b.since));
        if (!stopped.length) {
            return [];
        }
        const levels = recordedLevels(await this.ports.repo.all(), new Set(await this.ports.pinnedVersions()));
        // A metric is named once, also where a dashboard has two versions of it: by the one that stopped first.
        const first = new Map<string, UnrecordedMetric>();
        for (const { versionId, ...metric } of stopped) {
            if (levels.has(versionId) && !first.has(metric.metric)) {
                first.set(metric.metric, metric);
            }
        }
        return [...first.values()];
    }

    private async summary(
        access: Access,
        metric: StoredMetric & { versions: StoredMetricVersion[] },
        shown: StoredMetricVersion,
    ): Promise<MetricSummary> {
        const { reader } = access;
        const def = readMetricDefinition(shown.definition);
        const owner = reader.userId === metric.ownerUserId;
        const draft = metric.versions.find((v) => !isPublished(v));
        const newest = owner ? (await access.find(metric.name))?.versions.find(isPublished) : undefined;
        // Also beside an older version that wasn't a ratio yet.
        const inDraft = dataOf(draft);
        const pins = inDraft && 'parts' in inDraft ? inDraft.parts : [];
        const newerParts = (owner ? await this.partsSince(access, metric.name) : []).map((part) =>
            draft && pins.every((pin) => pin.metric !== part.metric || pin.version >= part.newer)
                ? { ...part, drafted: true as const }
                : part,
        );
        return {
            metric: metric.name,
            label: def?.label ?? metric.name,
            meaning: def?.meaning ?? '',
            kind: def?.kind ?? 'unsupported',
            ...(def && 'basis' in def && def.basis ? { basis: def.basis } : {}),
            ...(def && 'time' in def && def.time
                ? { datedBy: typeof def.time.field === 'string' ? def.time.field : def.time.field.coalesce }
                : {}),
            ...(shown.leavesOut.length ? { leavesOut: shown.leavesOut } : {}),
            ...(def?.kind === 'ratio' && def.numerator && def.denominator
                ? { ratioOf: [def.numerator, def.denominator] as [MetricPin, MetricPin] }
                : {}),
            unit: shown.unit,
            version: shown.version,
            status: isPublished(shown) ? 'published' : 'draft',
            ownerUserId: metric.ownerUserId,
            ...(metric.archivedAt !== null ? { archivedAt: metric.archivedAt } : {}),
            // It counts a draft's saves too, which nobody else may know of.
            ...(owner ? { revision: metric.revision } : {}),
            ...(draft ? { draftVersion: draft.version } : {}),
            ...(newest && !metric.versions.some((v) => v.version === newest.version)
                ? { unseenVersion: newest.version }
                : {}),
            ...(newerParts.length ? { newerParts } : {}),
            canEdit: owner && metric.archivedAt === null,
            ...(owner && isPerson(reader)
                ? metric.archivedAt === null
                    ? { canArchive: true as const }
                    : { canRestore: true as const }
                : {}),
            ...(!owner && (await this.mayTakeOver(access, metric.name)) ? { canTakeOver: true as const } : {}),
        };
    }

    // Checks -------------------------------------------------------------------

    /** One check of a definition, of the few a person asks for a minute. */
    private countCheck(reader: DataReader) {
        if (!this.validations.take(reader.userId)) {
            const max = METRIC_API_LIMITS.validationsPerMinute;
            throw new MetricError(
                `Too many metric checks: at most ${max} a minute. Wait a minute, then try again.`,
                429,
                METRIC_ROUTE_CODES.checkLimit,
                { params: { max } },
            );
        }
    }

    /**
     * Every problem of a definition as a save would list them; nothing is
     * saved. One with the name of the person's own metric is a change of it,
     * from `version`, or else from its draft or what is published now.
     */
    async validate(who: string | DataWriter, input: unknown, version?: number): Promise<MetricValidation> {
        const writer = writerOf(who);
        const reader = writerReader(writer);
        this.countCheck(reader);
        const checked = checkMetricDefinition(input);
        if (!checked.ok) {
            return { ok: false, problems: checked.problems };
        }
        const { metric: name } = checked.definition;
        const seen = await this.visible(this.access(reader), name).catch(() => undefined);
        const { problems, unit } =
            seen?.ownerUserId === reader.userId
                ? await this.change(
                      writer,
                      seen,
                      version ?? (seen.versions.find((v) => !isPublished(v)) ?? seen.versions[0]!).version,
                      checked.definition,
                  )
                : await this.check(reader, checked.definition, {});
        return problems.length || !unit ? { ok: false, problems } : { ok: true, problems: [], unit };
    }

    /** What keeps a definition of the right shape from being saved, or published, by this reader now; else its unit. */
    private async check(reader: DataReader, def: MetricDefinition, how: CheckFor): Promise<Checked> {
        const access = this.access(reader);
        const problems: SpecProblem[] = [];
        if (!how.trying && (how.of === undefined ? await this.ports.repo.taken(def.metric) : def.metric !== how.of)) {
            problems.push(
                how.of === undefined
                    ? this.nameTaken()
                    : coded('$.metric', 'metric_renamed', 'A metric keeps its name: what uses it names it.'),
            );
        }
        const fits: Checked =
            def.kind === 'ratio'
                ? await this.checkRatio(access, def, how)
                : liveProblems(this.ports.specs, reader, def);
        problems.push(...fits.problems);
        const same =
            how.wording || how.trying
                ? undefined
                : await this.sameFormula(access, def, how.of ?? def.metric, fits.parts);
        if (same) {
            problems.push(this.formulaTaken(same));
        }
        return { ...fits, problems };
    }

    /** The same words whoever has it, seen or not: a name is the one thing the workspace shares. */
    private nameTaken() {
        return coded('$.metric', 'name_taken', 'This name can’t be used: choose another.');
    }

    private formulaTaken(name: string) {
        return coded('$', 'same_formula', `This is the same as "${name}". Use that one.`, { name });
    }

    /** A live metric the reader sees that counts the same; one they can't see is never named. */
    private async sameFormula(access: Access, def: MetricDefinition, except: string, parts?: MetricParts) {
        for (const same of await this.ports.repo.withFormula(formulaKey(def), except, parts)) {
            const metric = await access.find(same.metric);
            const version = metric?.versions.find((v) => v.version === same.version);
            if (version && (await this.sees(access, metric!, version))) {
                return same.metric;
            }
        }
        return undefined;
    }

    private async checkRatio(access: Access, def: MetricDefinition, how: CheckFor): Promise<Checked> {
        const problems: SpecProblem[] = [];
        const parts: { numerator?: ResolvedPart; denominator?: ResolvedPart } = {};
        const ids: MetricParts = { numerator: null, denominator: null };
        for (const side of ['numerator', 'denominator'] as const) {
            const pin = def[side]!;
            const name = pin.metric;
            const part = await this.pinned(access, pin, how.parts?.[side]);
            const definition = definitionOf(part?.version);
            if (!part || !definition || !(await this.sees(access, part.metric, part.version))) {
                // `checkRatioParts` says there is none, whether it's missing, replaced or hidden.
                continue;
            }
            const { metric, version } = part;
            ids[side] = version.id;
            const at = `$.${side}`;
            if (metric.archivedAt !== null && !how.wording) {
                problems.push(coded(at, 'part_archived', `"${name}" is archived: use another metric.`, { name }));
            }
            if (how.publishing && !isPublished(version) && !how.publishing.has(pinKey(pin))) {
                problems.push(
                    coded(at, 'part_draft', `Version ${pin.version} of "${name}" is a draft: publish it first.`, {
                        name,
                        version: pin.version,
                    }),
                );
            }
            // A ratio has no unit of its own here; `checkRatioParts` refuses it as a part.
            const unit =
                definition.kind === 'ratio'
                    ? ({ unit: 'number' } as const)
                    : liveProblems(this.ports.specs, access.reader, definition).unit;
            const changed = unit && !how.wording && isPublished(version) && (await this.unitChange(access, version));
            if (!unit || changed) {
                problems.push(
                    coded(at, 'part_unfit', `"${name}" no longer fits its table: correct it first.`, { name }),
                );
            }
            parts[side] = { definition, version: pin.version, unit: unit ?? { unit: 'number' } };
        }
        const ratio = checkRatioParts(def, parts);
        problems.push(...ratio.problems);
        return { problems, parts: ids, ...(ratio.ok && !problems.length ? { unit: ratio.unit } : {}) };
    }

    // Figures ------------------------------------------------------------------

    /**
     * An unsaved definition's figure over a range, and a few of its rows, as
     * the reader: checked first as a save is, but for its name and formula,
     * then run by the data space's one spec runner, with a dashboard's cache,
     * limits, audit and timings.
     */
    async try(who: string | DataReader, body: TryMetricBody): Promise<MetricTry> {
        const reader = readerOf(who);
        this.countCheck(reader);
        const checked = checkMetricDefinition(body.definition);
        if (!checked.ok) {
            throw invalid(checked.problems);
        }
        const def = checked.definition;
        const { problems, unit } = await this.check(reader, def, { trying: true });
        if (problems.length || !unit) {
            throw invalid(problems);
        }
        const at = this.now();
        const how = this.asked(body, at);
        const reads = await this.reading(this.access(reader), def);
        const figures = await this.figures(reader, reads, how);
        const rows = def.kind === 'ratio' ? null : await this.rows(reader, def, how);
        const { exclude, ...all } = def;
        const whole = exclude?.length ? await this.figure(reader, all, { at, window: how.window }) : undefined;
        const after = await this.check(reader, def, { trying: true });
        if (after.problems.length || canonicalJson(after.unit) !== canonicalJson(unit)) {
            throw unitChanged();
        }
        const timeZone = this.ports.workspaceTimeZone();
        return {
            schema: METRICS_SCHEMA,
            unit,
            timeZone,
            at,
            ...figures,
            ...leftOutOfParts(reads),
            ...(whole ? { withExcluded: asNumber(whole.whole.value) } : {}),
            ...(hasLevel(reads) ? { asOf: todayIn(timeZone, at) } : {}),
            rows,
        };
    }

    /**
     * A saved version's figure over a range, for whoever reads its data: the
     * published one, else the reader's draft, when they name none. Refused
     * where the figure would be something else than what it is asked for as: in
     * another unit than the version was saved in, or a balance's value now as
     * its value then.
     */
    async query(
        who: string | DataReader,
        name: string,
        body: QueryMetricBody = {},
        signal?: AbortSignal,
    ): Promise<MetricFigure> {
        const reader = readerOf(who);
        const access = this.access(reader);
        const metric = await this.visible(access, name);
        const shown =
            body.version === undefined
                ? (metric.versions.find(isPublished) ?? metric.versions[0]!)
                : metric.versions.find((v) => v.version === body.version);
        if (!shown) {
            throw notFound();
        }
        if (!(await this.sees(access, metric, shown))) {
            throw new MetricError(
                'You can see what this metric means, but the data it counts is no longer available, or you don’t have access to it.',
                403,
                METRIC_ROUTE_CODES.noData,
            );
        }
        const def = definitionOf(shown);
        if (!def || (await this.unitChange(access, shown))) {
            throw unitChanged();
        }
        const at = this.now();
        const workspace = this.ports.workspaceTimeZone();
        const zone = body.timeZone ?? workspace;
        const how = { ...this.asked(body, at), ...(signal ? { signal } : {}) };
        const reads = await this.reading(access, def, shown.parts, isPublished(shown) ? shown.id : null);
        const holdsNow = (day: string) => containsDay(windowRange(how.window, day), day);
        const past = hasLevel(reads) && (!!body.bucket || !holdsNow(todayIn(zone, at)));
        const timeZone = past ? workspace : zone;
        const today = hasLevel(reads) ? todayIn(timeZone, at) : undefined;
        const isNow = today && holdsNow(today);
        if (past && reads.some(({ definition, versionId }) => definition.kind === 'balance' && !versionId)) {
            throw new MetricError(
                'This metric has a level in it, such as open orders, that isn’t published, and only its value now is known. Ask for it without steps, and for a range that includes today or none.',
                400,
                METRIC_ROUTE_CODES.noPast,
            );
        }
        const { parts: _, ...figures } = await this.figures(reader, reads, {
            ...how,
            timeZone,
            ...(past ? { past: today! } : {}),
        });
        // The check a dashboard makes after its reads: one that changed or went meanwhile isn't what was read.
        const use = { metric: name, version: shown.version, ...(shown.id ? { versionId: shown.id } : {}) };
        const [still] = await this.used(reader, [use], 'data');
        if (!still) {
            throw notFound();
        }
        if (still.unitChanged) {
            throw unitChanged();
        }
        return {
            metric: await this.summary(access, metric, shown),
            ...figures,
            ...leftOutOfParts(reads),
            timeZone,
            at,
            ...(isNow ? { asOf: today } : {}),
        };
    }

    /**
     * How a dashboard may show a version: the published one, else the reader's
     * draft, when they name none. Only for who reads its data, as the fields it
     * is split by are the data's.
     */
    async choices(who: string | DataReader, name: string, version?: number): Promise<MetricChoicesResponse> {
        const access = this.access(who);
        const metric = await this.readable(access, name);
        const shown = version ?? (metric.versions.find(isPublished) ?? metric.versions[0]!).version;
        const [found] = await this.used(who, [{ metric: name, version: shown }], 'data');
        if (!found) {
            throw notFound();
        }
        // A ratio is split by what both its parts have: a field is what the first of them says it is.
        const tables = readsOf(found.metric).map(({ source }) => {
            const { dataset, table } = source as { dataset: string; table: string };
            const { specs } = this.ports;
            return {
                kinds: specs.fieldKinds(access.reader, dataset, table),
                labels: new Map(
                    specs.declaredFields(access.reader, dataset, table).map(({ column, label }) => [column, label]),
                ),
            };
        });
        const choices = metricChoices(found.metric, (field) => {
            const kind = tables[0]!.kinds.get(field);
            const label = tables.map(({ labels }) => labels.get(field)).find(Boolean);
            return kind && tables.every(({ kinds }) => kinds.has(field))
                ? { kind, ...(label ? { label } : {}) }
                : undefined;
        });
        return { schema: METRICS_SCHEMA, choices };
    }

    /** The workspace's zone, whose days a metric counts. */
    timeZone() {
        return this.ports.workspaceTimeZone();
    }

    /** The range and steps asked for; the last 90 days when none is. */
    private asked({ range, bucket }: Pick<TryMetricBody, 'range' | 'bucket'>, at: number): Asked {
        const window = range ?? { last_n: { count: 90, unit: 'day' as const } };
        return { at, window, ...(bucket ? { bucket } : {}) };
    }

    /** What a definition reads tables by: itself, or a ratio's two parts, at the versions it was saved over (`saved`). */
    private async reading(
        access: Access,
        def: MetricDefinition,
        saved?: MetricParts | null,
        versionId?: string | null,
    ): Promise<[Reading] | [Reading, Reading]> {
        if (def.kind !== 'ratio') {
            return [{ definition: def, ...(versionId ? { versionId } : {}) }];
        }
        const part = async (side: 'numerator' | 'denominator'): Promise<Reading> => {
            const pin = def[side]!;
            const id = saved === undefined ? undefined : (saved?.[side] ?? null);
            const version = (await this.pinned(access, pin, id))?.version;
            const definition = definitionOf(version);
            if (!definition || definition.kind === 'ratio') {
                throw notFound();
            }
            return {
                definition,
                pin,
                ...(version && isPublished(version) && version.id ? { versionId: version.id } : {}),
            };
        };
        return [await part('numerator'), await part('denominator')];
    }

    /** What a part of a ratio is in as it is counted: by its columns now, which a draft's may have changed since. */
    private partUnit(reader: DataReader, { definition }: Reading): AmountUnit {
        return liveProblems(this.ports.specs, reader, definition).unit ?? { unit: 'number' };
    }

    /** One definition's figure, or one's over the other's: whole, and by its steps. */
    private async figures(
        reader: DataReader,
        [first, second]: [Reading] | [Reading, Reading],
        how: Asked,
        counted = (read: Reading) => this.counted(reader, read, how),
    ): Promise<
        Pick<MetricTry, 'value' | 'empty' | 'missing' | 'amountsUnchecked' | 'parts' | 'series' | 'range'> &
            Pick<MetricFigure, 'sample'>
    > {
        const top = await counted(first);
        const today = todayIn(how.timeZone ?? this.ports.workspaceTimeZone(), how.at);
        // A balance is of one day of its step: no days of it are missing.
        const ofDays = [first, second].some((one) => one && one.definition.kind !== 'balance');
        const cutBy = (series: ReturnType<typeof seriesOf>, range: MetricTry['range']) =>
            ofDays ? withCuts(series, range, how.bucket, today) : series;
        if (!second) {
            const { whole, note, unchecked, parts, steps, range } = top;
            return {
                ...answeredFigure(whole),
                ...(note ? { sample: note } : {}),
                ...unchecked,
                parts,
                ...(steps ? { series: cutBy(seriesOf(steps), range) } : {}),
                range,
            };
        }
        const bottom = await counted(second);
        const over = (a: Figure, b: Figure) =>
            dividedFigure(a, b, first.definition.kind as Exclude<MetricKind, 'ratio'>);
        const below = new Map(bottom.steps?.map((step) => [step.from, step]));
        const none: NotedFigure = { figure: { value: null, why: 'no_rows' } };
        const note = noteOfBoth(top.note, bottom.note);
        const range = top.range ?? bottom.range;
        return {
            ...answeredFigure(over(top.whole, bottom.whole)),
            ...(note ? { sample: note } : {}),
            ...top.unchecked,
            ...bottom.unchecked,
            parts: [
                {
                    name: first.pin!.metric,
                    version: first.pin!.version,
                    value: asNumber(top.whole.value),
                    unit: this.partUnit(reader, first),
                },
                {
                    name: second.pin!.metric,
                    version: second.pin!.version,
                    value: asNumber(bottom.whole.value),
                    unit: this.partUnit(reader, second),
                },
            ],
            ...(top.steps && bottom.steps
                ? {
                      series: cutBy(
                          seriesOf(
                              top.steps.map(({ from, figure, note: mine }) => {
                                  const under = below.get(from) ?? none;
                                  const note = noteOfBoth(mine, under.note);
                                  return { from, figure: over(figure, under.figure), ...(note ? { note } : {}) };
                              }),
                          ),
                          range,
                      ),
                  }
                : {}),
            range,
        };
    }

    /** What one definition counted: a level's past from its samples, anything else from its table. */
    private async counted(reader: DataReader, { definition: def, versionId }: Reading, how: Asked): Promise<Counted> {
        if (how.past === undefined || def.kind !== 'balance' || !versionId) {
            return this.figure(reader, def, how);
        }
        const range = windowRange(how.window, how.past);
        const now = async () => (await this.figure(reader, def, how)).whole;
        try {
            const { whole, steps } = await levelHistory(
                this.ports.samples,
                { versionId, datasetId: (def.source as { dataset: string }).dataset },
                { range, bucket: how.bucket, today: how.past },
                now,
                () => this.untried({ metric: def.metric, versionId }),
            );
            const partial = containsDay(range, how.past) ? { partial: true as const } : {};
            return {
                whole: whole.figure,
                ...(whole.note ? { note: whole.note } : {}),
                // A sample is read by the same query as the value now, so it has the same gaps.
                unchecked: uncheckedOf(countedQuery(def).counted),
                parts: [],
                ...(steps ? { steps } : {}),
                range: { ...range, ...partial },
            };
        } catch (error) {
            throw error instanceof RangeError ? tooManySteps() : error;
        }
    }

    /** One flow, distinct count or balance: its figure, its measures and its steps, from one query. */
    private async figure(reader: DataReader, def: MetricDefinition, how: Asked): Promise<Counted> {
        const { window, bucket, at, signal, timeZone } = how;
        const { query, measures, counts, counted } = countedQuery(def);
        const stepped = !!query.time && !!bucket;
        const figure = (row: SpecRow['values'] | undefined) =>
            readFigure(def.metric, def.kind as Exclude<MetricKind, 'ratio'>, counted, row);
        const result = await this.run(
            reader,
            {
                ...query,
                measures: [...measures, ...counts],
                ...(query.time ? { time: { ...query.time, ...(bucket ? { bucket } : {}) }, window } : {}),
                // The whole is the database's own, never the steps added up: a distinct count doesn't add up.
                ...(stepped ? { totals: true } : {}),
            },
            at,
            figureMeasures(def, counted),
            signal,
            timeZone,
        );
        if (stepped && result.truncated) {
            throw tooManySteps();
        }
        const whole = (stepped ? result.totals : result.rows[0]?.values) ?? undefined;
        const time = result.columns.find((column) => column.role === 'time')?.name;
        return {
            whole: figure(whole),
            unchecked: uncheckedOf(counted),
            parts: (def.measures ?? []).map(({ name }) => ({
                name,
                value: asNumber(whole?.[name]),
                unit: columnUnit(result.columns.find((column) => column.name === name)),
            })),
            ...(stepped && time
                ? {
                      steps: result.rows.flatMap(({ values }) =>
                          typeof values[time] === 'string' ? [{ from: values[time], figure: figure(values) }] : [],
                      ),
                  }
                : {}),
            range: result.window
                ? {
                      from: result.window.from,
                      to: result.window.to,
                      ...(result.window.partial ? { partial: true as const } : {}),
                  }
                : null,
        };
    }

    /** Some of the rows a metric counts, the newest first, then those without an amount. */
    private async rows(reader: DataReader, def: MetricDefinition, { window, at }: { window: QueryWindow; at: number }) {
        const { measures, ...query } = metricQuery(def);
        const { columns, rows } = await this.run(
            reader,
            { ...query, measures: measures!, ...(query.time ? { window } : {}) },
            at,
            behindFigure(def.value!, METRIC_API_LIMITS.triedRows),
        );
        return { columns, items: rows.map(({ values }) => values) };
    }

    private async run(
        reader: DataReader,
        spec: QuerySpec,
        at: number,
        figure?: FigureMeasures,
        signal?: AbortSignal,
        timeZone = this.ports.workspaceTimeZone(),
    ): Promise<SpecResult> {
        const body = { spec: { ...spec, timeZone } };
        const answer = await this.ports.specs
            .run(reader, body, 'dashboard', at, undefined, figure, signal)
            .catch((error: unknown) => {
                throw error instanceof DataError && error.code === TOO_MANY_BUCKETS ? tooManySteps() : error;
            });
        if ('ok' in answer) {
            throw invalid(answer.problems);
        }
        return answer;
    }

    // Writes -------------------------------------------------------------------

    /** A new metric, a draft at version 1. An agent's or a socio's is made for the person it acts for. */
    async create(who: string | DataWriter, body: CreateMetricBody): Promise<MetricResponse> {
        const writer = writerOf(who);
        const reader = writerReader(writer);
        const checked = checkMetricDefinition(body.definition);
        if (!checked.ok) {
            throw invalid(checked.problems);
        }
        const name = checked.definition.metric;
        const agent = draftsOnly(writer);
        const max = METRIC_API_LIMITS.agentDrafts;
        const made = await this.checkedTwice(
            () => this.fitting(reader, checked.definition, {}),
            (fits) =>
                this.ports.repo.insert(
                    { name, ownerUserId: writer.userId, createdFor: agent ? writer.userId : null },
                    this.saved(writer, checked.definition, fits),
                    agent ? { agentDraftLimit: max } : {},
                ),
        );
        if (made === 'taken') {
            throw invalid([this.nameTaken()]);
        }
        if (made === 'draft_limit') {
            throw new MetricError(
                `You already have ${max} draft metrics made by agents. Publish or archive some first, then try again.`,
                429,
                METRIC_ROUTE_CODES.draftLimit,
                { params: { max } },
            );
        }
        return this.read(reader, name);
    }

    /** The unit and the parts of a definition that may be saved; its problems thrown. */
    private async fitting(reader: DataReader, def: MetricDefinition, how: CheckFor) {
        const { problems, unit, parts } = await this.check(reader, def, how);
        if (problems.length || !unit) {
            throw invalid(problems);
        }
        return { unit, parts };
    }

    /**
     * A write that relies on a check, which runs again in the write's own
     * transaction: another save, an archived part, a column's new setting or lost
     * access can't come in between. It runs outside first, so that what the data
     * space records of a refusal stays.
     */
    private async checkedTwice<C, T>(check: () => Promise<C>, write: (checked: C) => Promise<T>): Promise<T> {
        await check();
        return this.ports.repo.together(async () => write(await check()));
    }

    private saved(
        writer: DataWriter,
        definition: MetricDefinition,
        { unit, parts }: { unit: MetricUnit; parts?: MetricParts },
    ) {
        return {
            definition,
            formula: formulaKey(definition),
            unit,
            savedBy: writer.userId,
            savedAt: this.now(),
            savedVia: writerVia(writer),
            parts: parts ?? null,
        };
    }

    /**
     * A change that starts from one version. A draft is changed in place. A
     * published version keeps its meaning: a new meaning goes to the next
     * version, a draft, and new wording to one more save of the same version,
     * seen at once, so only the person writes it.
     */
    async save(who: string | DataWriter, name: string, body: SaveMetricBody): Promise<MetricResponse> {
        const writer = writerOf(who);
        const reader = writerReader(writer);
        const version = await this.checkedTwice(
            () => this.toSave(writer, name, body),
            async ({ version, definition, ...fits }) => {
                const save = this.saved(writer, definition, fits);
                if (!(await this.ports.repo.save(name, version, save, body.baseRevision))) {
                    throw await this.conflict(reader, name);
                }
                return version;
            },
        );
        return this.read(reader, name, version);
    }

    /** What a change saves, and as which version; or the refusal of it. */
    private async toSave(writer: DataWriter, name: string, body: SaveMetricBody) {
        const metric = await this.editable(writerReader(writer), name, body.baseRevision);
        const checked = checkMetricDefinition(body.definition);
        if (!checked.ok) {
            throw invalid(checked.problems);
        }
        const { definition } = checked;
        const { version, problems, unit, parts } = await this.change(writer, metric, body.version, definition);
        if (problems.length || !unit) {
            throw invalid(problems);
        }
        return { version, definition, unit, parts };
    }

    /** A change of a version of the person's own metric: which version it would be, with its problems or its unit. */
    private async change(
        writer: DataWriter,
        metric: StoredMetricWithVersions,
        from: number,
        definition: MetricDefinition,
    ): Promise<Checked & { version: number }> {
        const reader = writerReader(writer);
        if (metric.archivedAt !== null) {
            throw this.isArchived();
        }
        const base = metric.versions.find((v) => v.version === from);
        if (!base) {
            throw notFound();
        }
        const before = definitionOf(base);
        const access = this.access(reader);
        // In another unit it counts something else, whatever the words: new wording would confirm that unseen.
        const wording =
            isPublished(base) &&
            !!before &&
            !meaningChanged(before, { ...definition, metric: before.metric }) &&
            !(await this.unitMoved(access, base));
        const all = await this.everyVersion(metric.name);
        let version = base.version;
        if (wording) {
            if (draftsOnly(writer)) {
                throw new MetricError(
                    'Agents change drafts only, and everyone sees this wording at once: ask the person to change it.',
                    403,
                    METRIC_ROUTE_CODES.draftsOnly,
                );
            }
        } else if (isPublished(base)) {
            const draft = all.find((v) => !isPublished(v));
            if (draft) {
                throw new MetricError(
                    `This metric already has a draft, version ${draft.version}: change that one.`,
                    409,
                    METRIC_ROUTE_CODES.draftExists,
                    { params: { version: draft.version } },
                );
            }
            version = Math.max(...all.map((v) => v.version)) + 1;
        }
        const { problems, unit, parts } = await this.check(reader, definition, {
            of: metric.name,
            wording,
            ...(draftsOnly(writer) ? { parts: keptParts(base, definition) } : {}),
        });
        if (!wording) {
            problems.push(...(await this.sameMeaning(access, all, definition)));
        }
        return { version, problems, ...(parts ? { parts } : {}), ...(unit && !problems.length ? { unit } : {}) };
    }

    /** A metric's versions, newest first, those over data its owner no longer reads too: what a new one is compared with. */
    private async everyVersion(name: string) {
        return (await this.ports.repo.get(name))?.versions ?? [];
    }

    /** A draft that counts what the published version already does, in the unit it was published in, isn't a new version. */
    private async sameMeaning(
        access: Access,
        versions: readonly StoredMetricVersion[],
        definition: MetricDefinition,
    ): Promise<SpecProblem[]> {
        const current = versions.find(isPublished);
        const before = definitionOf(current);
        return !before ||
            meaningChanged(before, { ...definition, metric: before.metric }) ||
            (await this.unitMoved(access, current!))
            ? []
            : [
                  coded(
                      '$',
                      'same_meaning',
                      `This counts the same as version ${current!.version}: change that version’s wording instead.`,
                      { version: current!.version },
                  ),
              ];
    }

    /** Of a person's drafts, by name, those this reader sees. */
    private async seenDrafts(access: Access, names: readonly string[]) {
        const seen: string[] = [];
        for (const name of names) {
            // Its draft, not only a version of it: that is what names the part.
            const versions = await this.visible(access, name).then(
                (metric) => metric.versions,
                () => [],
            );
            if (versions.some((version) => !isPublished(version))) {
                seen.push(name);
            }
        }
        return seen;
    }

    private isArchived() {
        return new MetricError('This metric is archived. Restore it first.', 409, METRIC_ROUTE_CODES.archived);
    }

    /**
     * The id of a version the reader sees, for what pins a draft (a dashboard):
     * kept with the pin on the server, and given back as `PublishPin.versionId`,
     * it stops the pin from meaning another version that has its name and number
     * since. A 404 for one they can't see. Never answered to a client.
     */
    async versionId(who: string | DataReader, pin: MetricPin): Promise<string> {
        const { versions } = await this.visible(this.access(who), pin.metric);
        const id = versions.find((version) => version.version === pin.version)?.id;
        if (!id) {
            throw notFound();
        }
        return id;
    }

    // Uses ---------------------------------------------------------------------

    async used(
        who: string | DataReader,
        uses: readonly MetricUse[],
        through: 'data' | 'dashboard',
        unread?: 'told',
    ): Promise<Array<UsedMetric | undefined>> {
        const access = this.access(who);
        return Promise.all(
            uses.map(async (use) => {
                const found = await this.usable(access, use, use.versionId);
                const reads = !!found && (await this.sees(access, found.metric, found.version));
                if (!found || (through === 'data' && !reads)) {
                    return undefined;
                }
                const { definition, unit, version, standing } = found;
                const parts = [];
                for (const pin of 'parts' in found.data ? found.data.parts : []) {
                    const part = await this.usable(access, pin, pin.id);
                    if (!part || part.definition.kind === 'ratio') {
                        return undefined;
                    }
                    parts.push(part);
                }
                const { unit: live, ...said } = reads ? await this.unitOf(access, version, unread, use.goingLive) : {};
                const [numerator, denominator] = await Promise.all(
                    parts.map(async (part) => ({
                        ...resolvedPart(part),
                        ...(live && !part.standing.published
                            ? { unit: (await this.unitNow(access, part.version)) ?? part.unit }
                            : {}),
                    })),
                );
                const { recounted } = await this.recounted(access, found);
                // Who reads a ratio reads both.
                const readsParts = await Promise.all(
                    parts.map((part) => reads || this.sees(access, part.metric, part.version)),
                );
                return {
                    standing,
                    metric: {
                        definition,
                        unit: live ?? unit,
                        version: version.version,
                        ...(numerator && denominator ? { parts: { numerator, denominator } } : {}),
                    },
                    parts: parts.map((part) => part.standing),
                    readsParts,
                    archived: found.metric.archivedAt !== null,
                    ...(standing.ownerUserId === access.reader.userId ? { revision: found.metric.revision } : {}),
                    reads,
                    ...said,
                    // By its own data: the version meant may be over some they don't read.
                    ...(await this.newerThan(access, found)),
                    ...(recounted ? { recounted } : {}),
                    madeAt: found.metric.createdAt,
                };
            }),
        );
    }

    /** What there is to say of the unit of one whose data the reader reads. */
    private async unitOf(
        access: Access,
        version: StoredMetricVersion,
        unread: 'told' | undefined,
        goingLive = false,
    ): Promise<Pick<UsedMetric, 'unitChanged' | 'unread'> & { unit?: MetricUnit }> {
        try {
            if (goingLive && !isPublished(version)) {
                const unit = await this.unitLive(access, version);
                return unit ? { unit } : { unitChanged: true };
            }
            return (await this.unitChange(access, version)) ? { unitChanged: true } : {};
        } catch (error) {
            // Its file is missing, damaged or in use.
            if (unread && error instanceof DataError) {
                return { unread: true };
            }
            throw error;
        }
    }

    /** The newest version published since one, of those whose data the reader reads, and that `may` be taken. */
    private async newerThan(
        access: Access,
        { metric, version }: { metric: StoredMetricWithVersions; version: StoredMetricVersion },
        may: (version: StoredMetricVersion) => boolean = () => true,
    ) {
        const since = metric.versions
            .filter((one) => isPublished(one) && one.version > version.version && may(one))
            .sort((a, b) => b.version - a.version);
        for (const one of since) {
            if (await this.sees(access, metric, one)) {
                return { newer: one.version };
            }
        }
        return {};
    }

    /** What a version counts, as a key: a ratio's by what its two parts count, whichever versions of them it names. */
    private async countKey(access: Access, version: StoredMetricVersion): Promise<string> {
        const data = dataOf(version);
        if (!data || !('parts' in data)) {
            return version.formula;
        }
        const parts = await Promise.all(data.parts.map((pin) => this.usable(access, pin, pin.id)));
        return parts.every((part) => !!part) ? parts.map((part) => part!.version.formula).join(' ') : version.formula;
    }

    /** `UsedMetric.recounted`, and when the first version after this one that counts otherwise came out. */
    private async recounted(
        access: Access,
        { metric, version }: { metric: StoredMetricWithVersions; version: StoredMetricVersion },
    ): Promise<{ recounted?: Recounted; until?: number }> {
        const { newer } = await this.newerThan(access, { metric, version });
        const newest = metric.versions.find((one) => one.version === newer);
        if (!newest) {
            return {};
        }
        const [mine, theirs] = [await this.countKey(access, version), await this.countKey(access, newest)];
        if (mine === theirs) {
            return {};
        }
        let changed = newest;
        let until = newest;
        let same = true;
        const between = metric.versions
            .filter((one) => isPublished(one) && one.version > version.version && one.version < newest.version)
            .sort((a, b) => b.version - a.version);
        for (const one of between) {
            // Nothing is told of one whose data they don't read, not even that there is one.
            if (!(await this.sees(access, metric, one))) {
                continue;
            }
            const key = await this.countKey(access, one);
            same &&= key === theirs;
            changed = same ? one : changed;
            until = key === mine ? until : one;
        }
        return {
            recounted: {
                version: newest.version,
                publishedAt: newest.publishedAt!,
                changedAt: changed.publishedAt!,
                changedBy: changed.publishedBy,
                ...((await this.sees(access, metric, version))
                    ? { changes: await this.countedOtherwise(access, version, newest) }
                    : {}),
            },
            until: until.publishedAt!,
        };
    }

    /** What a newer version counts otherwise, in short: of two that whoever asks reads. */
    private async countedOtherwise(
        access: Access,
        from: StoredMetricVersion,
        to: StoredMetricVersion,
    ): Promise<CountChanges> {
        const [was, is] = [definitionOf(from), definitionOf(to)];
        if (!was || !is) {
            return { changes: [{ what: 'other' }] };
        }
        const [mine, theirs] = [await this.divided(access, was, from.parts), await this.divided(access, is, to.parts)];
        const changes = versionChanges(
            { definition: was, version: from.version, unit: from.unit, ...mine.told },
            { definition: is, version: to.version, unit: to.unit, ...theirs.told },
            (id) => id,
        );
        const formulas = new Map<string, string>();
        for (const pin of [from, to].flatMap((version) => {
            const data = dataOf(version);
            return data && 'parts' in data ? data.parts : [];
        })) {
            const part = await this.usable(access, pin, pin.id);
            if (part) {
                formulas.set(`${pin.metric} ${pin.version}`, part.version.formula);
            }
        }
        const formulaOf = ({ metric, version }: { metric: string; version: number }) =>
            formulas.get(`${metric} ${version}`);
        const labels = { from: this.labelsOf(access, was), to: this.labelsOf(access, is) };
        return countChanges(
            changes,
            (column, side) => labels[side]().get(column),
            (one, other) => formulaOf(one) !== undefined && formulaOf(one) === formulaOf(other),
            [was, is].some(({ measures }) => measures?.some(({ verified }) => verified)),
        );
    }

    /** What people call the columns of a metric's table, read once it is asked for. */
    private labelsOf({ reader }: Access, { source }: MetricDefinition) {
        let found: Map<string, string> | undefined;
        return () =>
            (found ??= new Map(
                source && 'dataset' in source
                    ? this.ports.specs
                          .declaredFields(reader, source.dataset, source.table)
                          .flatMap(({ column, label }) => (label ? [[column, label] as const] : []))
                    : [],
            ));
    }

    /**
     * The parts of a ratio with a newer version, for its owner: of its newest
     * published version, since that is what a new one would start from.
     */
    private async partsSince(access: Access, name: string): Promise<NewerPart[]> {
        const metric = await access.find(name);
        const data = dataOf(metric?.versions.find(isPublished));
        const told: NewerPart[] = [];
        if (metric?.ownerUserId !== access.reader.userId || metric.archivedAt !== null || !data || 'dataset' in data) {
            return told;
        }
        for (const pin of data.parts) {
            const part = await this.pinned(access, pin, pin.id);
            if (!part) {
                // Taking a newer one of the other would put whatever has this one's name in its place.
                return [];
            }
            if (part.metric.archivedAt !== null || told.some((one) => one.metric === pin.metric)) {
                continue;
            }
            // A ratio can't be a part of another: a version that became one leaves those before it.
            const { newer } = await this.newerThan(access, part, (one) => {
                const kind = definitionOf(one)?.kind;
                return kind !== undefined && kind !== 'ratio';
            });
            if (newer === undefined) {
                continue;
            }
            const version = part.metric.versions.find((one) => one.version === newer)!;
            const kept = ((await access.kept(name, pin.metric)) ?? 0) >= newer;
            told.push({
                metric: pin.metric,
                version: pin.version,
                label: wordsOf(part.metric, version).label,
                newer,
                ...(kept ? { kept } : {}),
            });
        }
        return told;
    }

    /** `MetricUsesShape.newerParts`. */
    async newerParts(userId: string, names: readonly string[]): Promise<Record<string, NewerPart[]>> {
        const access = this.access(userId);
        const told: Array<[string, NewerPart[]]> = [];
        for (const name of new Set(names)) {
            const parts = await this.partsSince(access, name);
            if (parts.length) {
                told.push([name, parts]);
            }
        }
        return Object.fromEntries(told);
    }

    /**
     * `PUT /metrics/:name/newer-parts`: its owner stays with the parts as they are, and isn't told again of those
     * newer versions. What names no such version of a part changes nothing. Taking one back always
     * works, also while nothing is told of it. The metric itself doesn't change.
     */
    async keepParts(userId: string, name: string, { keep, of }: KeepPartsBody): Promise<MetricNewerParts> {
        await this.owned(userId, name);
        await this.ports.repo.together(async () => {
            const access = this.access(userId);
            if ((await access.find(name))?.ownerUserId !== userId) {
                return;
            }
            if (of !== undefined && (await this.partsNow(userId, name, this.now()))?.told.of !== of) {
                throw await this.conflict(access.reader, name);
            }
            const told = new Map((await this.partsSince(access, name)).map(({ metric, newer }) => [metric, newer]));
            const kept = Object.entries(keep).filter(
                ([part, version]) => version === null || version <= (told.get(part) ?? 0),
            );
            if (kept.length) {
                await this.ports.repo.keepParts(name, userId, kept);
            }
        });
        return { schema: METRICS_SCHEMA, newerParts: await this.partsSince(this.access(userId), name) };
    }

    /** Refuses anyone but a metric's owner as a change of it does: it isn't theirs, or it isn't there. */
    private async owned(userId: string, name: string) {
        if ((await this.ports.repo.get(name))?.ownerUserId !== userId) {
            await this.editable(readerOf(userId), name);
        }
    }

    /**
     * `POST /metrics/:name/newer-parts/compare`. What it says and what its figures
     * are of are looked at again once those are read: where either isn't what it was, all of it is read once more.
     */
    async compareParts(userId: string, name: string, signal?: AbortSignal): Promise<ComparePartsResponse> {
        await this.owned(userId, name);
        this.countCheck(readerOf(userId));
        const at = this.now();
        for (let again = false; ; again = true) {
            const is = await this.partsNow(userId, name, at);
            const figures = is && (await this.partsFigures(userId, is, at, signal));
            const after = is && (await this.partsNow(userId, name, at));
            if (!figures || !after) {
                return { schema: METRICS_SCHEMA, comparison: null };
            }
            const same = canonicalJson(is.told) === canonicalJson(after.told);
            const steady = is.state !== undefined && is.state === after.state;
            if (same && (steady || again)) {
                const { ways, ...told } = after.told;
                return {
                    schema: METRICS_SCHEMA,
                    comparison: {
                        ...told,
                        ways: ways.map((way, i) => ({ ...way, ...(figures[i] ? { figures: figures[i] } : {}) })),
                        ...(steady ? {} : { unsteady: true as const }),
                    },
                };
            }
            if (again) {
                throw await this.conflict(readerOf(userId), name);
            }
        }
    }

    /**
     * `POST /metrics/:name/newer-parts/publish`: the ratio over the parts its
     * owner compared, saved and published in one unit of work. Erden's check, which
     * takes seconds, runs before it, over what is then written: where the ratio, a
     * version taken or anything checked isn't what it was, nothing is.
     */
    async publishParts(userId: string, name: string, body: PublishPartsBody): Promise<MetricResponse> {
        await this.owned(userId, name);
        const writer = writerOf(userId);
        const reader = readerOf(userId);
        const first = await this.overParts(userId, name, body);
        await this.passesErden(userId, [first.going], first.parts).catch(async (error: unknown) => {
            // What it refuses is of what they compared: where that isn't so any more, they're told that instead.
            if (error instanceof MetricError && error.code === METRIC_ROUTE_CODES.invalid) {
                await this.overParts(userId, name, body);
            }
            throw error;
        });
        await this.ports.repo
            .together(async () => {
                const now = await this.overParts(userId, name, body);
                if (canonicalJson(now) !== canonicalJson(first)) {
                    throw new MetricMoved('revision', name);
                }
                const { going, fits, revision } = now;
                const { definition, version, unit } = going;
                const save = this.saved(writer, definition, fits);
                if (!(await this.ports.repo.save(name, version, save, revision))) {
                    throw new MetricMoved('revision', name);
                }
                const draft = { metric: name, version, revision: revision + 1, formula: save.formula, unit };
                await this.ports.repo.publish([draft], userId, save.savedAt);
            })
            .catch(async (error: unknown) => {
                throw await this.refusalOf(reader, error);
            });
        return this.read(userId, name, first.going.version);
    }

    /** A ratio over newer versions of its parts, as it would be saved now; refused where they aren't those `take` names. */
    private async overParts(userId: string, name: string, { of, take }: PublishPartsBody) {
        const access = this.access(userId);
        const metric = await access.find(name);
        const current = metric?.versions.find(isPublished);
        const before = definitionOf(current);
        const newer = (await this.partsSince(access, name)).filter((part) => Object.hasOwn(take, part.metric));
        const same =
            newer.length === Object.keys(take).length && newer.every((part) => take[part.metric] === part.newer);
        if (!metric || !before || !same || (await this.partsNow(userId, name, this.now()))?.told.of !== of) {
            throw await this.conflict(access.reader, name);
        }
        const { revision } = metric;
        const saved = await this.toSave(writerOf(userId), name, {
            ...{ version: current!.version, baseRevision: revision },
            definition: withParts(before, newer),
        });
        const { version, definition, unit, parts: ids } = saved;
        const parts: VersionedMetric[] = [];
        for (const pin of [definition.numerator!, definition.denominator!]) {
            const part = (await this.pinned(access, pin))!.version;
            parts.push({ definition: definitionOf(part)!, version: pin.version, unit: part.unit });
        }
        return { revision, going: { definition, version, unit }, fits: { unit, parts: ids }, parts };
    }

    /** What a ratio's owner is told of its newer parts now, but for the figures; how each way is read; and the state of all that. */
    private async partsNow(userId: string, name: string, at: number) {
        const access = this.access(userId);
        const { reader } = access;
        const newer = await this.partsSince(access, name);
        const metric = await access.find(name);
        const current = metric?.versions.find(isPublished);
        const def = definitionOf(current);
        if (!newer.length || !current || !def) {
            return undefined;
        }
        const names = new Map(this.ports.specs.sources(reader).map((source) => [source.id, source.name]));
        const parts: ComparedNewerPart[] = [];
        for (const part of newer) {
            const its = (await access.find(part.metric))!;
            const [from, to] = [part.version, part.newer].map((n) =>
                its.versions.find(({ version }) => version === n)!,
            );
            const [was, is] = [definitionOf(from), definitionOf(to)];
            const told = was && is && (await this.sees(access, its, from!));
            parts.push({
                ...part,
                ...(told
                    ? {
                          changes: versionChanges(
                              { definition: was, version: part.version, unit: from!.unit },
                              { definition: is, version: part.newer, unit: to!.unit },
                              (id) => names.get(id) ?? id,
                          ),
                      }
                    : {}),
            });
        }
        const each = newer.map((part) => [part]);
        const ways: PartsComparison['ways'] = [];
        const reads: Array<[Reading] | [Reading, Reading] | undefined> = [];
        for (const take of [[], ...each, ...(newer.length > 1 ? [newer] : [])]) {
            const way = withParts(def, take);
            // As it is, its name and what it counts are its own already, and its figures are in the unit it was saved with.
            const checked = await this.check(reader, way, {
                ...(take.length ? { of: name } : { trying: true }),
                publishing: new Set(),
            });
            const holds =
                !take.length &&
                (await this.sees(access, metric!, current)) &&
                !(await this.unitChange(access, current));
            const unit = take.length ? checked.unit : holds ? current.unit : undefined;
            const { problems } = checked;
            ways.push({ take: take.map((part) => part.metric), problems, ...(unit ? { unit } : {}) });
            reads.push(unit && (await this.reading(access, way)));
        }
        const today = todayIn(this.ports.workspaceTimeZone(), at);
        const draft = metric!.versions.find((v) => !isPublished(v));
        const periods = COMPARED_PERIODS.map((period) => ({ period, ...windowRange(period, today) }));
        const compared = { metric: name, label: def.label, version: current.version, ways, periods };
        // Every version it is made of, by its last save, and whose it is: also what the page doesn't show of them.
        const madeOf = [[metric!.ownerUserId, current.id, current.revision]];
        for (const pin of [def.numerator!, def.denominator!]) {
            const { ownerUserId, versions } = (await access.find(pin.metric))!;
            const newest = newer.find((part) => part.metric === pin.metric)?.newer;
            for (const { version, id, revision } of versions) {
                if (version === pin.version || version === newest) {
                    madeOf.push([ownerUserId, id, revision]);
                }
            }
        }
        const of = canonicalJson({ ...compared, parts: parts.map(({ kept: _, ...part }) => part), madeOf });
        return {
            told: {
                ...{ ...compared, parts, at, of: createHash('sha256').update(of).digest('base64url') },
                ...(draft ? { draftVersion: draft.version } : {}),
            } satisfies PartsComparison,
            reads,
            state: await this.stateOf(userId, reads.flat()),
        };
    }

    /** What tells the data and the recorded nights behind these from any other time; nothing once some can't be read. */
    private async stateOf(userId: string, reads: ReadonlyArray<Reading | undefined>) {
        const states = new Set<string>();
        try {
            for (const read of reads) {
                const { dataset } = (read?.definition.source ?? {}) as { dataset?: string };
                if (dataset !== undefined) {
                    states.add(this.ports.specs.dataVersion(userId, dataset));
                }
                if (read?.definition.kind === 'balance' && read.versionId) {
                    const { taken, latest } = await this.ports.samples.span({ versionId: read.versionId, split: '' });
                    states.add(`${read.versionId} ${taken ?? ''} ${latest?.day ?? ''}`);
                }
            }
        } catch (error) {
            if (error instanceof DataError) {
                return undefined;
            }
            throw error;
        }
        return JSON.stringify([...states]);
    }

    /**
     * A figure that is one of several. One that takes too long, or whose table went since it was checked (`run`
     * refuses that), leaves the others: what is so now is looked at next. Too many reads a minute doesn't.
     */
    private async figureOrFailed(
        counted: ReturnType<Metrics['figures']>,
        signal: AbortSignal | undefined,
    ): Promise<PartsFigure> {
        try {
            const { value, empty, sample } = await counted;
            return { value, ...(empty ? { empty } : {}), ...(sample ? { sample } : {}) };
        } catch (error) {
            const one = error instanceof DataError || error instanceof MetricError;
            if (signal?.aborted || !one || error.status === 429) {
                throw error;
            }
            return { failed: true };
        }
    }

    /** Each way's figures, period by period: what two ways divide alike is read once. */
    private async partsFigures(
        userId: string,
        { told, reads }: NonNullable<Awaited<ReturnType<Metrics['partsNow']>>>,
        at: number,
        signal?: AbortSignal,
    ): Promise<Array<PartsFigure[] | undefined>> {
        const reader = readerOf(userId);
        const today = todayIn(this.ports.workspaceTimeZone(), at);
        const figures = reads.map((read) => read && ([] as PartsFigure[]));
        for (const { period, from, to } of told.periods) {
            const read = new Map<string, Promise<Counted>>();
            await Promise.all(
                reads.map(async (way, i) => {
                    if (!way) {
                        return;
                    }
                    const isNow = containsDay({ from, to }, today);
                    const past = hasLevel(way) && !isNow ? { past: today } : {};
                    const how: Asked = { at, window: period, ...past, ...(signal ? { signal } : {}) };
                    const counted = this.figures(reader, way, how, (part) => {
                        const key = `${pinKey(part.pin!)} ${how.past ?? ''}`;
                        const counted = read.get(key) ?? this.counted(reader, part, how);
                        read.set(key, counted);
                        return counted;
                    });
                    const figure = await this.figureOrFailed(counted, signal);
                    const asOf = !('failed' in figure) && hasLevel(way) && isNow ? { asOf: today } : {};
                    figures[i]!.push({ ...figure, ...asOf });
                }),
            );
        }
        return figures;
    }

    /** `MetricUsesShape.kept`. */
    async kept(who: string | DataReader, { use, range, splits }: LevelAsk): Promise<LevelKept | undefined> {
        const readable = async () => {
            const [found] = await this.used(who, [use], 'dashboard');
            return found?.reads && !found.unitChanged ? found : undefined;
        };
        const definition = (await readable())?.metric.definition;
        if (definition?.kind !== 'balance') {
            return undefined;
        }
        const { reader } = this.access(who);
        const { dataset } = definition.source as { dataset: string };
        const samplesBy = async (split: string): Promise<KeptSamples> => {
            const of = { versionId: use.versionId!, split };
            // One of another dataset would be another version's: nothing is ever shown of data nobody checked.
            const samples = (await this.ports.samples.between(of, range.from, range.to)).filter(
                ({ datasetId }) => datasetId === dataset,
            );
            const { first, latest } = await this.ports.samples.span(of);
            const untried = latest ? undefined : await (untriedOnce ??= this.untried(use));
            return { samples, ...(first === undefined ? {} : { first }), ...(untried ? { untried } : {}) };
        };
        let untriedOnce: Promise<UntriedLevel | undefined> | undefined;
        const sampled = new Map(splitsOf(this.ports.specs, reader, definition).map((split) => [split.field, split]));
        const options = optionsOf(this.ports.specs, reader, definition);
        const [split, ...more] = splits;
        const never = split !== undefined && !more.length ? sampled.get(split)?.why : undefined;
        const kept: LevelKept = {
            whole: await samplesBy(''),
            columns: splits.map((field) => ({
                name: field,
                kind: sampled.get(field)?.kind ?? 'text',
                role: 'group',
                field,
                ...(options.get(field)?.length ? { options: options.get(field) } : {}),
            })),
            ...(never ? { never } : {}),
            ...(split === undefined || more.length || never
                ? {}
                : {
                      split: await samplesBy(split),
                      isChoice: choicesOf(this.ports.specs, reader, definition, split),
                  }),
        };
        return (await readable()) ? kept : undefined;
    }

    /** Whether a level no night of which was tried is recorded from now on, as the sampler decides it (`MetricSampler`). */
    private async untried({
        metric: name,
        versionId,
    }: Pick<LevelAsk['use'], 'metric' | 'versionId'>): Promise<UntriedLevel | undefined> {
        const metric = await this.ports.repo.get(name);
        const version = metric?.versions.find(({ id }) => id === versionId);
        if (!metric || !version || !this.ports.records) {
            return undefined;
        }
        if (!isPublished(version)) {
            return 'draft';
        }
        const pinned = new Set(await this.ports.pinnedVersions());
        if (!recordedLevels(await this.ports.repo.all(), pinned).has(versionId!)) {
            return metric.archivedAt === null ? 'old_version' : undefined;
        }
        const { ownerUserId: userId } = metric;
        if (!this.ports.records() || !this.ports.specs.activePeople().includes(userId)) {
            return undefined;
        }
        const [owned] = await this.used({ kind: 'user', userId }, [{ metric: name, version: version.version }], 'data');
        return owned && !owned.unitChanged ? 'starts' : undefined;
    }

    /** The version a use means, when this server can read its definition and it isn't someone else's draft. */
    private async usable(access: Access, pin: MetricPin, id?: string | null) {
        const found = await this.pinned(access, pin, id);
        const definition = definitionOf(found?.version);
        const data = dataOf(found?.version);
        const versionId = found?.version.id;
        if (!found || !definition || !data || !versionId) {
            return undefined;
        }
        const { metric, version } = found;
        const published = isPublished(version);
        if (!published && metric.ownerUserId !== access.reader.userId) {
            return undefined;
        }
        const standing: MetricStanding = {
            metric: metric.name,
            version: version.version,
            versionId,
            ownerUserId: metric.ownerUserId,
            published,
        };
        return { metric, version, definition, data, unit: version.unit, standing };
    }

    /** One draft published by its owner; one already published is answered as it is. */
    async publish(userId: string, name: string, { of, ...pin }: PublishMetricBody): Promise<MetricResponse> {
        /** Refuses once what they decided by isn't so any more; without `of`, they decided by the revision alone. */
        const asCompared = async () => {
            // Who isn't its owner is refused as without it, below.
            if (of === undefined || (await this.ports.repo.get(name))?.ownerUserId !== userId) {
                return;
            }
            if ((await this.draftNow(userId, name))?.told.of !== of) {
                throw await this.conflict(readerOf(userId), name);
            }
        };
        await asCompared();
        await this.publishWith(
            userId,
            [{ metric: name, ...pin, inUse: true }],
            async () => undefined,
            asCompared,
        ).catch(async (error: unknown) => {
            // What is refused is of what they compared: where that isn't so any more, they're told that instead.
            if (error instanceof MetricError && error.code === METRIC_ROUTE_CODES.invalid) {
                await asCompared();
            }
            throw error;
        });
        return this.read(userId, name, pin.version);
    }

    /**
     * `POST /metrics/:name/draft/compare`, for the draft's owner. What it says is looked at again once the figures
     * are read: where it isn't what it was, or the data changed meanwhile, all of it is read once more.
     */
    async compareDraft(userId: string, name: string, signal?: AbortSignal): Promise<CompareDraftResponse> {
        await this.owned(userId, name);
        const reader = readerOf(userId);
        this.countCheck(reader);
        const at = this.now();
        const how: Asked = { ...this.asked({}, at), ...(signal ? { signal } : {}) };
        for (let again = false; ; again = true) {
            const is = await this.draftNow(userId, name);
            if (!is) {
                return { schema: METRICS_SCHEMA, comparison: null };
            }
            const figures = await Promise.all(
                is.reads.map((read) => read && this.figureOrFailed(this.figures(reader, read, how), signal)),
            );
            const after = await this.draftNow(userId, name);
            const steady = is.state !== undefined && is.state === after?.state;
            if (after?.told.of === is.told.of && (steady || again)) {
                const { draft, published, ...told } = is.told;
                const [counts, counted] = figures;
                const flows = is.reads.some((read) => read?.some(({ definition }) => definition.kind !== 'balance'));
                return {
                    schema: METRICS_SCHEMA,
                    comparison: {
                        ...told,
                        losesDashboards: (await this.usingDraft(reader, is.id)).dashboards,
                        at,
                        draft: { ...draft, ...(counts ? { figure: counts } : {}) },
                        ...(published ? { published: { ...published, ...(counted ? { figure: counted } : {}) } } : {}),
                        ...(flows
                            ? { range: windowRange(how.window, todayIn(this.ports.workspaceTimeZone(), at)) }
                            : {}),
                        ...(steady ? {} : { unsteady: true as const }),
                    },
                };
            }
            if (again) {
                throw await this.conflict(reader, name);
            }
        }
    }

    /** `POST /metrics/:name/versions/compare`, for who reads both: what one version says otherwise than an older one. */
    async compareVersions(
        userId: string,
        name: string,
        { from, to }: CompareMetricVersionsBody,
    ): Promise<MetricVersionsCompared> {
        const access = this.access(userId);
        const metric = await this.readable(access, name);
        // Both have to be theirs to know of, before anything is said of either.
        const both = [from, to].map((asked) => {
            const version = metric.versions.find((one) => one.version === asked);
            const definition = definitionOf(version);
            if (!version || !definition) {
                throw notFound();
            }
            return { asked, version, definition };
        });
        const sides = [];
        for (const { asked, version, definition } of both) {
            // Its owner knows of a version whose data they can't read any more, but not what it counts.
            if (!(await this.sees(access, metric, version))) {
                return { schema: METRICS_SCHEMA, from, to, hidden: asked };
            }
            const { told } = await this.divided(access, definition, version.parts);
            sides.push({ definition, version: asked, unit: version.unit, ...told });
        }
        const names = new Map(this.ports.specs.sources(access.reader).map((source) => [source.id, source.name]));
        const changes = versionChanges(sides[0]!, sides[1]!, (id) => names.get(id) ?? id);
        return { schema: METRICS_SCHEMA, from, to, changes };
    }

    /** What the owner of a draft decides by, but for the figures; how both are read; and the state of the data behind. */
    private async draftNow(userId: string, name: string) {
        const access = this.access(userId);
        const { reader } = access;
        // Only what they may read of it: after a takeover, a draft or a version from before may not be theirs to know.
        const metric = await this.readable(access, name);
        const draft = metric.versions.find((v) => !isPublished(v));
        const def = definitionOf(draft);
        if (!draft || !def) {
            return undefined;
        }
        // The one that is published, though they may not read that: never an older one in its place.
        const newest = (await access.find(name))!.versions.find(isPublished);
        const current = metric.versions.find((v) => v.version === newest?.version);
        const before = current && (await this.sees(access, metric, current)) ? definitionOf(current) : undefined;
        const problems: SpecProblem[] =
            metric.archivedAt !== null ? [] : await this.draftProblems(userId, metric, draft);
        const over = draft.parts ?? { numerator: null, denominator: null };
        const { unit } = await this.check(reader, def, { trying: true, parts: over });
        const was = before && !(await this.unitChange(access, current!)) ? current!.unit : undefined;
        const names = new Map(this.ports.specs.sources(reader).map((source) => [source.id, source.name]));
        const mine = await this.divided(access, def, draft.parts);
        const theirs = before && (await this.divided(access, before, current!.parts));
        const told = {
            revision: metric.revision,
            draft: { version: draft.version, label: def.label, meaning: def.meaning, ...(unit ? { unit } : {}) },
            ...(before ? { published: { version: current!.version, ...(was ? { unit: was } : {}) } } : {}),
            ...(before
                ? {
                      changes: versionChanges(
                          { definition: before, version: current!.version, unit: current!.unit, ...theirs?.told },
                          { definition: def, version: draft.version, unit: unit ?? draft.unit, ...mine.told },
                          (id) => names.get(id) ?? id,
                      ),
                  }
                : {}),
            problems,
        };
        // Every version it is made of, by its last save, and whose it is: also what the page doesn't show of them.
        const madeOf = [
            [
                metric.ownerUserId,
                metric.archivedAt,
                draft.id,
                draft.revision,
                newest?.id ?? null,
                newest?.revision ?? null,
            ],
            ...mine.madeOf,
            ...(theirs?.madeOf ?? []),
        ];
        const of = createHash('sha256')
            .update(canonicalJson({ ...told, definition: def, madeOf }))
            .digest('base64url');
        const reads = [
            unit && (await this.reading(access, def, draft.parts)),
            was && (await this.reading(access, before!, current!.parts, current!.id)),
        ];
        return { id: draft.id, told: { ...told, of }, reads, state: await this.stateOf(userId, reads.flat()) };
    }

    /** What keeps a draft from being published now, as publishing it would say, but for Erden's check. */
    private async draftProblems(userId: string, { name, revision }: StoredMetric, { version }: StoredMetricVersion) {
        const problems = await this.publishProblems(userId, [{ metric: name, version, baseRevision: revision }]);
        return problems.map(({ metric: _, ...problem }) => problem);
    }

    /**
     * The two parts a ratio was saved over (`saved`), as they are now, for what is said of them and for the mark; none
     * for any other metric. One that is gone, or that the reader can't read, isn't told, whatever has its name by now.
     */
    private async divided(access: Access, def: MetricDefinition, saved: MetricParts | null | undefined) {
        const parts: ResolvedPart[] = [];
        const madeOf: unknown[] = [];
        for (const side of ['numerator', 'denominator'] as const) {
            const pin = def[side];
            const part = pin && (await this.pinned(access, pin, saved?.[side] ?? null));
            const definition = definitionOf(part?.version);
            if (part && definition && (await this.sees(access, part.metric, part.version))) {
                const { id, version, revision, unit } = part.version;
                parts.push({ definition, version, unit });
                madeOf.push([part.metric.ownerUserId, part.metric.archivedAt, id, revision]);
            } else {
                madeOf.push(null);
            }
        }
        const [first, second] = parts;
        return { told: first && second ? { parts: { numerator: first, denominator: second } } : {}, madeOf };
    }

    /**
     * Drafts published together, checked as the person publishing them: a
     * draft ratio with its draft parts, or whatever a dashboard uses, which
     * `write` publishes in the same unit of work. Versions already published
     * need nothing, but a new use of one (not `inUse`: what is published
     * already has it) has to be of a metric that isn't archived, whose unit is
     * still what it was, over data the person reads.
     *
     * The checks run first, Erden's too, and again but for Erden's in that
     * unit of work: what they say now is a refusal, and a draft that would go
     * live otherwise than it was checked is a conflict. Where only the wording
     * of a published part changed under Erden's check, that runs once more.
     */
    async publishWith<T>(
        userId: string,
        pins: readonly PublishPin[],
        write: (drafts: readonly MetricPin[]) => Promise<T>,
        before?: () => Promise<unknown>,
    ): Promise<T> {
        let first: MetricPublish[] | undefined;
        for (let again = false; ; again = true) {
            const { drafts, going, parts } = await this.toPublish(userId, pins);
            first ??= drafts;
            const checked = await this.passesErden(userId, going, parts);
            const published = await this.ports.repo
                .together(async () => {
                    await before?.();
                    const now = await this.toPublish(userId, pins);
                    const moved = first!.find(
                        (draft, i) => canonicalJson(draft) !== canonicalJson(now.drafts[i] ?? null),
                    );
                    if (moved) {
                        throw new MetricMoved('revision', moved.metric);
                    }
                    if (checked && canonicalJson(now.parts) !== canonicalJson(parts)) {
                        return undefined;
                    }
                    await this.ports.repo.publish(first!, userId, this.now());
                    return { result: await write(first!.map(({ metric, version }) => ({ metric, version }))) };
                })
                .catch(async (error: unknown) => {
                    throw await this.refusalOf(readerOf(userId), error);
                });
            if (published) {
                return published.result;
            }
            if (again) {
                throw this.tryAgain();
            }
        }
    }

    /** `MetricUsesShape.publishProblems`. */
    async publishProblems(userId: string, pins: readonly PublishPin[]): Promise<MetricProblem[]> {
        try {
            await this.toPublish(userId, pins);
            return [];
        } catch (error) {
            if (error instanceof MetricError && error.code === METRIC_ROUTE_CODES.invalid) {
                return error.extra.problems as MetricProblem[];
            }
            throw error;
        }
    }

    /** Whether Erden checked these. Where it can't, Socio's own checks stand (`ErdenAnswer`). */
    private async passesErden(userId: string, going: readonly VersionedMetric[], parts: readonly VersionedMetric[]) {
        const { erden } = this.ports;
        if (!going.length || !erden?.on(userId)) {
            return false;
        }
        const answer = await erden.metrics(going, parts);
        if (answer.status === 'failed') {
            throw invalid(answer.problems);
        }
        if (answer.status === 'busy') {
            throw this.tryAgain();
        }
        return answer.status === 'passed';
    }

    private tryAgain() {
        return new MetricError(
            'This couldn’t be checked just now, so nothing was published. Try again in a moment.',
            409,
            METRIC_ROUTE_CODES.checkAgain,
        );
    }

    /** Why nothing new may use a published version. */
    private async unfit(access: Access, { name, archivedAt }: StoredMetric, version: StoredMetricVersion) {
        const label = definitionOf(version)?.label ?? name;
        if (archivedAt !== null) {
            return coded('$', 'metric_archived', `"${name}" is archived: use another metric.`, { name, label });
        }
        if (await this.unitChange(access, version)) {
            const message = `The unit of "${name}" changed since version ${version.version}: its owner has to confirm a new version.`;
            return coded('$', 'metric_unit_changed', message, { name, label, version: version.version });
        }
        return undefined;
    }

    /**
     * The drafts among `pins`, each as it would go live now; or every problem of
     * them. With what Erden checks: them (`going`), and the published versions their ratios divide.
     */
    private async toPublish(userId: string, pins: readonly PublishPin[]) {
        const reader = readerOf(userId);
        const found: Array<{
            metric: string;
            revision: number;
            draft: StoredMetricVersion;
        }> = [];
        const problems: MetricProblem[] = [];
        for (const pin of new Map(pins.map((p) => [pinKey(p), p])).values()) {
            const access = this.access(reader);
            const seen = await this.visible(access, pin.metric);
            const version = seen.versions.find((v) => v.version === pin.version);
            if (!version || (pin.versionId !== undefined && pin.versionId !== version.id)) {
                throw notFound();
            }
            if (isPublished(version)) {
                if (!pin.inUse && !(await this.sees(access, seen, version))) {
                    throw notFound();
                }
                const wrong = !pin.inUse && (await this.unfit(access, seen, version));
                if (wrong) {
                    problems.push({ ...wrong, metric: pin.metric });
                }
                continue;
            }
            const metric = await this.editable(reader, pin.metric, pin.baseRevision);
            if (metric.archivedAt !== null) {
                throw this.isArchived();
            }
            found.push({ metric: pin.metric, revision: metric.revision, draft: version });
        }
        const publishing = new Set(found.map(({ metric, draft }) => pinKey({ metric, version: draft.version })));
        const drafts: MetricPublish[] = [];
        const going: VersionedMetric[] = [];
        const parts = new Map<string, VersionedMetric>();
        for (const { metric, revision, draft } of found) {
            const checked = checkMetricDefinition(draft.definition);
            const wrong = [...checked.problems];
            if (checked.ok) {
                const { definition } = checked;
                const over = draft.parts ?? { numerator: null, denominator: null };
                const live = await this.check(reader, definition, { of: metric, publishing, parts: over });
                const all = await this.everyVersion(metric);
                wrong.push(...live.problems, ...(await this.sameMeaning(this.access(reader), all, definition)));
                if (live.unit) {
                    // The unit just checked, whatever the columns said when the draft was saved.
                    const { version, formula } = draft;
                    drafts.push({ metric, version, revision, formula, unit: live.unit });
                    going.push({ definition, version, unit: live.unit });
                    for (const pin of [definition.numerator, definition.denominator]) {
                        const part =
                            pin && !publishing.has(pinKey(pin)) && (await this.pinned(this.access(reader), pin));
                        const divided = part && definitionOf(part.version);
                        if (divided) {
                            const { unit } = part.version;
                            parts.set(pinKey(pin), { definition: divided, version: pin.version, unit });
                        }
                    }
                }
            }
            problems.push(...wrong.map((problem) => ({ ...problem, metric })));
        }
        if (problems.length) {
            throw invalid(problems);
        }
        return { drafts, going, parts: [...parts.values()] };
    }

    /**
     * Taken out of use by its owner, or brought back; one that already is, is answered as it is.
     * An admin may take one out of use whose data was deleted; nobody brings that back.
     */
    async archive(
        userId: string,
        name: string,
        body: ArchiveMetricBody,
        archived = true,
    ): Promise<MetricResponse | MetricGone> {
        const reader = readerOf(userId);
        const check = async () => {
            const gone = await this.dataGone(this.access(reader), name);
            if (gone && !archived) {
                throw new MetricError(
                    'The data this metric counts was deleted, so it can’t be brought back.',
                    409,
                    METRIC_ROUTE_CODES.dataGone,
                );
            }
            const metric = gone ?? (await this.editable(reader, name));
            const done = (metric.archivedAt !== null) === archived;
            if ((gone && !isMeant(gone, userId, body.id)) || (!done && metric.revision !== body.baseRevision)) {
                throw await this.conflict(reader, name);
            }
            return done;
        };
        try {
            await this.checkedTwice(check, async (done) => {
                if (!done && !(await this.ports.repo.archive(name, archived, userId, this.now(), body.baseRevision))) {
                    throw await this.conflict(reader, name);
                }
            });
        } catch (error) {
            throw await this.refusalOf(reader, error);
        }
        return (await this.openGone(userId, name)) ?? this.read(reader, name);
    }

    /**
     * Removed for good, with every save and all that was recorded of it, and its
     * name free: only one whose data was deleted, by its owner or an admin, and a
     * published one only once it is archived. What used it says that it is gone.
     */
    async remove(userId: string, name: string, { baseRevision, id }: ArchiveMetricBody): Promise<MetricRemoved> {
        const reader = readerOf(userId);
        const check = async () => {
            const access = this.access(reader);
            const gone = await this.dataGone(access, name);
            // A 404 for who can't see it, and a 403 for who isn't its owner, as with any change.
            const metric = gone ?? (await this.editable(reader, name));
            if (gone && !isMeant(gone, userId, id)) {
                throw await this.conflict(reader, name);
            }
            if (!gone || !this.goneTo(userId, gone, new Set()).canRemove) {
                throw new MetricError(
                    'Only an archived metric whose data was deleted can be removed.',
                    409,
                    METRIC_ROUTE_CODES.notRemovable,
                );
            }
            if (metric.revision !== baseRevision) {
                throw await this.conflict(reader, name);
            }
            return metric;
        };
        await this.checkedTwice(check, async ({ ownerUserId }) => {
            await this.keepLabels(name);
            if (!(await this.ports.repo.remove(name, baseRevision, userId))) {
                throw await this.conflict(reader, name);
            }
            await this.ports.forgetOnDashboards?.(name);
            this.ports.audit({
                actor: userId,
                action: 'delete',
                targetKind: 'metric',
                targetId: name,
                detail: `removed for good, as its data was deleted${ownerUserId === userId ? '' : `; it was ${ownerUserId}’s`}`,
            });
        });
        return { schema: METRICS_SCHEMA, removed: name };
    }

    /** Why a write that moved on under it didn't happen; any other error as it is. */
    private async refusalOf(reader: DataReader, error: unknown) {
        if (!(error instanceof MetricMoved)) {
            return error;
        }
        const { metric, other } = error;
        if (error.why !== 'formula') {
            return this.conflict(reader, metric);
        }
        // It reads the same data, which this person may have lost: then they aren't told its name.
        const seen = await this.readable(this.access(reader), other!).then(
            () => true,
            () => false,
        );
        const taken = seen
            ? this.formulaTaken(other!)
            : coded('$', 'same_formula_hidden', 'Another published metric already counts the same.');
        return invalid([{ ...taken, metric }]);
    }

    /**
     * Why an admin, by themselves, may take a metric over: its owner is no
     * longer an active person, or can't read the data of its published version
     * now, so nobody could correct it. The admin has to read that data: in
     * other hands that can't, it would be stuck again.
     */
    private async mayTakeOver(access: Access, name: string): Promise<'left' | 'unreadable' | undefined> {
        const { reader } = access;
        if (!isPerson(reader) || !this.ports.isAdmin(reader.userId)) {
            return undefined;
        }
        const metric = await access.find(name);
        const current = metric?.versions.find(isPublished);
        if (!current || metric!.ownerUserId === reader.userId || !(await this.sees(access, metric!, current))) {
            return undefined;
        }
        if (!this.ports.specs.activePeople().includes(metric!.ownerUserId)) {
            return 'left';
        }
        const owner = readerOf(metric!.ownerUserId);
        const seen = await this.sees({ ...access, reader: owner, reads: this.reads(owner) }, metric!, current);
        return seen ? undefined : 'unreadable';
    }

    /**
     * A metric whose owner has left, or can't read its data any more, made the
     * admin's who asks, if they read it: anyone who changes a metric must. Only a published one: another person's
     * draft is never seen. One whose data was deleted any admin may take: they get to save a
     * version over other data, not to read what it was. A person's data given to someone else takes its
     * metrics along without this (`infra/sqlite/ownership.ts`).
     */
    async takeOver(
        userId: string,
        name: string,
        { id }: TakeOverMetricBody = {},
    ): Promise<MetricResponse | MetricGone> {
        const reader = readerOf(userId);
        const check = async () => {
            const access = this.access(reader);
            const gone = await this.dataGone(access, name);
            const { ownerUserId } = gone ?? (await this.visible(access, name));
            if (ownerUserId === userId) {
                return undefined;
            }
            if (gone && !isMeant(gone, userId, id)) {
                throw await this.conflict(reader, name);
            }
            const why = gone ? ('gone' as const) : await this.mayTakeOver(access, name);
            if (!why) {
                throw new MetricError(
                    'Only a workspace admin who can read its data can take over a metric, once its owner has left or can’t read that data.',
                    403,
                    METRIC_ROUTE_CODES.notYours,
                );
            }
            return { ownerUserId, why };
        };
        await this.checkedTwice(check, async (from) => {
            if (
                from &&
                (await this.ports.repo.handOver(name, from.ownerUserId, userId, this.now(), {
                    unseen: from.why === 'gone',
                }))
            ) {
                this.ports.audit({
                    actor: userId,
                    action: 'transfer',
                    targetKind: 'metric',
                    targetId: name,
                    detail: `taken over from ${from.ownerUserId}${TAKEN_WHY[from.why]}`,
                });
            }
        });
        return (await this.openGone(userId, name)) ?? this.read(reader, name);
    }

    /**
     * A draft thrown away: that version of a published metric, or the whole of
     * one never published, archived or not, whose name is then free. An agent or
     * a socio discards only a draft that nobody else saved. The answer names the
     * person's other drafts that use it, metrics and dashboards: it is gone from them until the person
     * saves them again, whatever has its name and number by then.
     */
    async discard(who: string | DataWriter, name: string, body: DiscardMetricBody): Promise<MetricDiscarded> {
        const writer = writerOf(who);
        const reader = writerReader(writer);
        const { gone, id } = await this.checkedTwice(
            () => this.toDiscard(writer, name, body),
            async (id) => {
                await this.keepLabels(name, body.version);
                const what = await this.ports.repo.discard(name, body.version, body.baseRevision);
                if (!what) {
                    throw await this.conflict(reader, name);
                }
                return { gone: what, id };
            },
        );
        const { over, dashboards } = await this.usingDraft(reader, id);
        const freed = gone === 'metric';
        const pin = { metric: name, version: body.version };
        return {
            schema: METRICS_SCHEMA,
            discarded: pin,
            freed,
            // Whoever has a freed name since, it isn't what is left of this one.
            metric: freed ? null : await this.stillReads(reader, name),
            usedBy: await this.seenDrafts(
                this.access(reader),
                over.map((draft) => draft.name),
            ),
            dashboards,
        };
    }

    /** Leaves dashboards what a metric, or one version of it, was called: it is about to go. In the same unit of work, so only with it. */
    private async keepLabels(name: string, only?: number) {
        const { versions = [] } = (await this.ports.repo.get(name)) ?? {};
        const lost = versions.flatMap(({ id, version, definition }) => {
            const { label } = definition as { label?: unknown };
            return id && typeof label === 'string' && (only ?? version) === version ? [{ versionId: id, label }] : [];
        });
        await this.ports.keepLabelsOnDashboards?.(lost);
    }

    /** The person's other drafts that use the draft `id`, and their dashboards that do, themselves or through one of those. */
    private async usingDraft(reader: DataReader, id: string | null | undefined) {
        const over = id ? await this.ports.repo.draftsUsing(reader.userId, id) : [];
        // A dashboard is seen without its metrics' data: one over a ratio this reader can't read is lost to it too.
        const lost = [id, ...over.map((draft) => draft.id)].filter((one) => typeof one === 'string');
        return { over, dashboards: (await this.ports.draftDashboards?.(reader, lost)) ?? [] };
    }

    /** The metric as the reader sees it now; null when they see nothing of it. */
    private async stillReads(reader: DataReader, name: string) {
        try {
            return (await this.read(reader, name)).metric;
        } catch (error) {
            if (error instanceof MetricError) {
                return null;
            }
            throw error;
        }
    }

    /** The id of the person's draft to discard; refused when it isn't theirs now, or isn't the agent's own. */
    private async toDiscard(writer: DataWriter, name: string, body: DiscardMetricBody) {
        const { versions } = await this.editable(writerReader(writer), name, body.baseRevision);
        const draft = versions.find((v) => v.version === body.version);
        if (!draft) {
            throw notFound();
        }
        if (isPublished(draft)) {
            throw new MetricError(
                'This version is published, so it stays. Archive the metric to take it out of use.',
                409,
                METRIC_ROUTE_CODES.published,
            );
        }
        const via = writerVia(writer);
        if (via !== null && (await this.ports.repo.savers(name, draft.version)).some((saver) => saver !== via)) {
            throw new MetricError(
                'Agents discard only the drafts they made themselves: ask the person to discard this one.',
                403,
                METRIC_ROUTE_CODES.notItsDraft,
            );
        }
        return draft.id;
    }
}
