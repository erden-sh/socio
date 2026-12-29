/**
 * What takes the nightly samples: each published level's value, late in the
 * workspace's day, whole and then by its splits.
 *
 * - Which: a metric's newest published version, the versions published
 *   dashboards use, however old, and the levels a ratio among those divides.
 * - As whom: its owner, on a schedule (`DataReader.scheduled`), checked before a
 *   read and again as it is kept. An owner who left, or can't read the data any
 *   more, is why there is no sample; nobody else's access stands in. One audit
 *   entry for a night, dataset and owner is stored before the first read.
 * - When: in the last hour before the next day starts in the workspace's zone.
 *   A value counts for the day it was read on, from start to end, so a day that
 *   wasn't sampled stays without one: no later value ever takes its place.
 *
 * A read of an analytical table that runs out of time may end the process that
 * everyone's analytical queries share. So one that did waits for the next night,
 * and a split that did several nights in a row isn't read again.
 *
 * It runs on the leader alone, one read at a time. What one tick doesn't get to,
 * the next does, until the day ends.
 */
import { setImmediate as othersTurn } from 'node:timers/promises';

import { DataError } from '@socio/foundation/dataspace/data-error';
import { addDays, todayIn, zoneStart } from '@socio/shared/dataset-query/dates';
import type { SpecCell, SpecResult } from '@socio/shared/dataset-query/result';
import type { MetricDefinition } from '@socio/shared/metrics/definition';
import { figureMeasures, readFigure, rowCounts } from '@socio/shared/metrics/figure';
import { metricQuery } from '@socio/shared/metrics/query';
import { addedUp, METRIC_SAMPLE_LIMITS, sampleSplits, type MetricSampleState } from '@socio/shared/metrics/samples';

import type { DataSpecsShape, ScheduledReads } from '../dataspace/contract.js';

import type { MetricUsesShape } from './contract.js';
import type { MetricRepository, StoredMetricVersion } from './domain/repositories.js';
import type { SampleKey, SampleOutcome, SampleRepository, StoredSample } from './domain/samples.js';

/** How long before the day ends its samples are taken. */
export const SAMPLE_WINDOW_MS = 60 * 60_000;
/** How long after a sample couldn't be taken it is tried again. */
export const SAMPLE_RETRY_MS = 10 * 60_000;

export interface SamplerPorts {
    metrics: Pick<MetricUsesShape, 'used'>;
    repo: Pick<MetricRepository, 'all' | 'get' | 'together'>;
    samples: Pick<SampleRepository, 'record' | 'ofDay' | 'statesBefore'>;
    specs: Pick<
        DataSpecsShape,
        'run' | 'fieldKinds' | 'declaredFields' | 'activePeople' | 'longestReadMs' | 'scheduledReads'
    >;
    /** The version ids published dashboards use. */
    pinnedVersions: () => Promise<string[]>;
    /** Whether a person has metrics: only what they own is sampled then. */
    enabled: (userId: string) => boolean;
    workspaceTimeZone: () => string;
    log: (line: string) => void;
    now?: () => number;
}

/** The day being sampled, when it ends, and until when this process leads (`signal`). */
interface Night {
    day: string;
    timeZone: string;
    end: number;
    signal: AbortSignal;
}
interface Target {
    metric: string;
    version: number;
    versionId: string;
    ownerUserId: string;
    /** The dataset and table it reads. */
    table: string;
}
/** One go at a night: what is left of it, and what was kept before. */
interface Run extends Night {
    targets: Target[];
    kept: ReadonlyMap<string, StoredSample>;
    /** The tables whose allowance is used up: asked again at the next tick, not once for each figure. */
    full: Set<string>;
    /** What is left to read without a leave, by owner and dataset; made once, when a leave is first needed. */
    due?: Map<string, Set<string>>;
}
/** A version as its owner may read it now, or why they can't. */
type Look = { ownerUserId: string; datasetId: string } & (
    | { definition: MetricDefinition }
    | { why: Extract<MetricSampleState, 'unit_changed' | 'owner_left' | 'owner_no_access'> }
);
/** What was read of a split, by what its field's choices are when it is kept. */
type SplitRead = (isChoice: (value: SpecCell) => boolean) => SampleOutcome;
/** How one sample went: settled for the day, to be tried again, or no more reads in this run. */
type Took = 'settled' | 'again' | 'stop';

const none = (state: Exclude<MetricSampleState, 'taken'>): SampleOutcome => ({ state, figure: null, groups: null });
const isPublished = ({ publishedAt }: Pick<StoredMetricVersion, 'publishedAt'>) => publishedAt !== null;
/** The states that aren't tried again the same night: the others may pass. */
const SETTLED: readonly MetricSampleState[] = ['taken', 'too_many_groups', 'other_values', 'timed_out', 'too_slow'];
const figureKey = (versionId: string, split: string) => JSON.stringify([versionId, split]);
/** A day as the audit names it. */
const dayName = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
const isSettled = ({ state }: Pick<StoredSample, 'state'>) => SETTLED.includes(state);
/** Where a stored definition reads; nothing for a ratio. */
const sourceOf = (definition: unknown) =>
    (definition as { source?: { dataset?: string; table?: string } } | null)?.source ?? {};
const tableOf = (definition: unknown) => {
    const { dataset, table } = sourceOf(definition);
    return JSON.stringify([dataset, table]);
};
const groupKey = ({ ownerUserId, datasetId }: Look) => JSON.stringify([ownerUserId, datasetId]);
const leaveKey = (look: Look, versionId: string, split: string) =>
    JSON.stringify([look.ownerUserId, look.datasetId, versionId, split]);

export class MetricSampler {
    private now: () => number;
    private stopping = new AbortController();
    private running: Promise<void> | undefined;
    /** Until when a read that was told to stop may still run in the analytics process. */
    private busyUntil = 0;
    /** The versions with nothing left to take on `day`. */
    private complete = { day: '', versions: new Set<string>() };
    /** The leave to read each figure still to be read, by owner and dataset too: from the audit entry that counts it. */
    private leave = new Map<string, ScheduledReads>();
    /** The day it was last said that some samples weren't taken. */
    private said = '';
    /** The day it was last said that analytical queries left no room for samples. */
    private saidBusy = '';

    constructor(private ports: SamplerPorts) {
        this.now = ports.now ?? (() => Date.now());
    }

    /** This process leads from now on. */
    start() {
        if (this.stopping.signal.aborted) {
            this.stopping = new AbortController();
        }
    }

    /** It leads no more: the read that runs is told to stop, and nothing is kept after this. */
    async stop() {
        this.stopping.abort();
        // What it failed with is the tick's to report.
        await this.running?.catch(() => undefined);
        this.leave.clear();
    }

    /** Takes what is due now, if anything; one run at a time. */
    tick(): Promise<void> {
        return (this.running ??= this.run().finally(() => {
            this.running = undefined;
        }));
    }

    /** The day whose last hour it is, if it is one's. */
    private night(): Night | undefined {
        const now = this.now();
        const timeZone = this.ports.workspaceTimeZone();
        const day = todayIn(timeZone, now);
        const end = zoneStart(addDays(day, 1), timeZone);
        return end - now <= SAMPLE_WINDOW_MS ? { day, timeZone, end, signal: this.stopping.signal } : undefined;
    }

    /** Whether it is still that day, in the same zone, with this process leading ever since. */
    private still({ day, timeZone, signal }: Night) {
        return !signal.aborted && this.ports.workspaceTimeZone() === timeZone && todayIn(timeZone, this.now()) === day;
    }

    /** Whether one more read may start: it can end before the day does, and none runs beside it. */
    private mayRead(night: Night) {
        const now = this.now();
        if (!this.still(night) || now < this.busyUntil) {
            return false;
        }
        if (now + this.ports.specs.longestReadMs() <= night.end) {
            return true;
        }
        if (this.said !== night.day) {
            this.said = night.day;
            this.ports.log(`Metrics: ${night.day} ends before every sample of it is taken; the rest stay missing.`);
        }
        return false;
    }

    private async run() {
        const night = this.night();
        if (!night) {
            return;
        }
        if (this.complete.day !== night.day) {
            this.complete = { day: night.day, versions: new Set() };
            this.leave.clear();
        }
        const targets = (await this.targets()).filter(({ versionId }) => !this.complete.versions.has(versionId));
        const kept = new Map(
            (await this.ports.samples.ofDay(night.day)).map((s) => [figureKey(s.versionId, s.split), s] as const),
        );
        const run: Run = { ...night, targets, kept, full: new Set() };
        /** Versions with a sample to try again later. */
        const open = new Set<string>();
        const settle = async (target: Target, split: string): Promise<Took> => {
            const sample = kept.get(figureKey(target.versionId, split));
            const took =
                sample && isSettled(sample)
                    ? 'settled'
                    : run.full.has(target.table) || (sample && this.now() - sample.takenAt < SAMPLE_RETRY_MS)
                      ? 'again'
                      : await this.take(run, target, split);
            if (took !== 'settled') {
                open.add(target.versionId);
            }
            return took;
        };
        // Every whole figure first: a night cut short lacks splits before it lacks a metric.
        for (const target of targets) {
            await othersTurn();
            if ((await settle(target, '')) === 'stop') {
                return;
            }
        }
        const slow = new Set(
            (await this.ports.samples.ofDay(night.day)).flatMap(({ versionId, split, state }) =>
                split === '' && state === 'timed_out' ? [versionId] : [],
            ),
        );
        for (const target of targets.filter(({ versionId }) => !open.has(versionId))) {
            if (run.full.has(target.table)) {
                continue;
            }
            await othersTurn();
            // Where the whole ran out of time, its splits would too.
            for (const split of slow.has(target.versionId) ? [] : this.splits(await this.look(target))) {
                if ((await settle(target, split)) === 'stop') {
                    return;
                }
            }
            if (!open.has(target.versionId)) {
                this.complete.versions.add(target.versionId);
            }
        }
    }

    /** The published levels to sample, each once. */
    private async targets(): Promise<Target[]> {
        const all = await this.ports.repo.all();
        const pinned = new Set(await this.ports.pinnedVersions());
        const published = new Map(
            all.flatMap((metric) =>
                metric.versions.flatMap((version) =>
                    version.id !== null && isPublished(version) ? [[version.id, { metric, version }] as const] : [],
                ),
            ),
        );
        const wanted = new Set<string>();
        for (const [id, { metric, version }] of published) {
            const newest = metric.archivedAt === null && metric.versions.find(isPublished) === version;
            if (newest || pinned.has(id)) {
                for (const one of [id, version.parts?.numerator, version.parts?.denominator]) {
                    if (one) {
                        wanted.add(one);
                    }
                }
            }
        }
        return [...wanted].flatMap((versionId) => {
            const { metric, version } = published.get(versionId) ?? {};
            const level = (version?.definition as { kind?: unknown } | undefined)?.kind === 'balance';
            if (!metric || !version || !level || !this.ports.enabled(metric.ownerUserId)) {
                return [];
            }
            const { name, ownerUserId } = metric;
            return [
                { metric: name, version: version.version, versionId, ownerUserId, table: tableOf(version.definition) },
            ];
        });
    }

    /** How many of a person's metrics are recorded each night with their access, as things stand. */
    async recorded(userId: string): Promise<number> {
        const theirs = (await this.targets()).filter(({ ownerUserId }) => ownerUserId === userId);
        const uses = await this.ports.metrics.used({ kind: 'user', userId }, theirs, 'data');
        return new Set(theirs.filter((_, i) => uses[i] && !uses[i].unitChanged).map(({ metric }) => metric)).size;
    }

    /** What its owner may read of it now; undefined once it is gone. */
    private async look(target: Target): Promise<Look | undefined> {
        const metric = await this.ports.repo.get(target.metric);
        const version = metric?.versions.find(({ id }) => id === target.versionId);
        const { dataset: datasetId } = sourceOf(version?.definition);
        if (!metric || !datasetId) {
            return undefined;
        }
        const { ownerUserId } = metric;
        const of = { ownerUserId, datasetId };
        if (!this.ports.specs.activePeople().includes(ownerUserId)) {
            return { ...of, why: 'owner_left' };
        }
        const [use] = await this.ports.metrics.used({ kind: 'user', userId: ownerUserId }, [target], 'data');
        if (!use) {
            return { ...of, why: 'owner_no_access' };
        }
        return use.unitChanged ? { ...of, why: 'unit_changed' } : { ...of, definition: use.metric.definition };
    }

    /** The fields a version is sampled by, as its owner reads them now. */
    private splits(look: Look | undefined): string[] {
        if (!look || 'why' in look) {
            return [];
        }
        const { ownerUserId: userId, datasetId, definition } = look;
        const { source, dimensions = [] } = definition;
        const kinds = this.ports.specs.fieldKinds(
            { kind: 'user', userId },
            datasetId,
            (source as { table: string }).table,
        );
        return sampleSplits(dimensions, (field) => kinds.get(field)).flatMap(({ field, why }) => (why ? [] : [field]));
    }

    /** What tells whether a value is one of the choices the split's field has now, a yes or no, or empty. A column may hold anything else. */
    private choices(look: Extract<Look, { definition: MetricDefinition }>, split: string) {
        const { ownerUserId: userId, datasetId, definition } = look;
        const { table } = definition.source as { table: string };
        const field = this.ports.specs
            .declaredFields({ kind: 'user', userId }, datasetId, table)
            .find(({ column, kind }) => column === split && kind === 'select');
        const choices = new Set(field?.settings?.options?.map(({ id }) => id));
        return (value: SpecCell) => value === null || typeof value === 'boolean' || choices.has(String(value));
    }

    /**
     * The leave to read one figure of a dataset, as its owner. Without one yet,
     * an audit entry is stored first, for all that is left to read there tonight.
     */
    private async leaveFor(run: Run, versionId: string, split: string, look: Look): Promise<[string, ScheduledReads]> {
        const { ownerUserId: userId, datasetId } = look;
        const mine = leaveKey(look, versionId, split);
        const had = this.leave.get(mine);
        if (had) {
            return [mine, had];
        }
        run.due ??= await this.due(run);
        const due = new Set([...(run.due.get(groupKey(look)) ?? []), mine]);
        const what = `Nightly samples of ${dayName.format(Date.parse(run.day))}`;
        const reads = await this.ports.specs.scheduledReads({ userId, datasetId, upTo: due.size, what });
        run.due.delete(groupKey(look));
        for (const one of due) {
            this.leave.set(one, reads);
        }
        return [mine, reads];
    }

    /** What is left to read that no leave covers, by owner and dataset. */
    private async due(run: Run): Promise<Map<string, Set<string>>> {
        const due = new Map<string, Set<string>>();
        for (const target of run.targets) {
            await othersTurn();
            const look = await this.look(target);
            if (!look || 'why' in look) {
                continue;
            }
            const group = due.get(groupKey(look)) ?? new Set();
            due.set(groupKey(look), group);
            for (const split of ['', ...this.splits(look)]) {
                const sample = run.kept.get(figureKey(target.versionId, split));
                const one = leaveKey(look, target.versionId, split);
                if (!(sample && isSettled(sample)) && !this.leave.has(one)) {
                    group.add(one);
                }
            }
        }
        return due;
    }

    /** One sample read and kept, or why there is none. */
    private async take(night: Run, target: Target, split: string): Promise<Took> {
        if (!this.mayRead(night)) {
            return 'stop';
        }
        let takenAt = this.now();
        const before = await this.look(target);
        if (!before) {
            return 'again';
        }
        const outcome =
            'why' in before
                ? none(before.why)
                : (await this.tooSlow({ versionId: target.versionId, day: night.day, split }))
                  ? none('too_slow')
                  : // One that can't even be asked for holds up no other.
                    await this.read(night, target, before, split, (at) => (takenAt = at)).catch(() => none('failed'));
        // Nothing was read, and nothing is kept: the next tick asks again, and the other figures go on.
        if (outcome === 'later') {
            return 'again';
        }
        // A value read past the day's end, or in another zone's day, is no value of this one.
        if (!outcome || !this.still(night)) {
            return 'stop';
        }
        return this.ports.repo.together(async () => {
            const after = await this.look(target);
            // It may have waited for its turn to write: asked again here, with nothing between this and the write.
            if (!this.still(night)) {
                return 'stop';
            }
            // In other hands since, or readable again: the next try is as things are now.
            if (!after || after.ownerUserId !== before.ownerUserId || ('why' in before && !('why' in after))) {
                return 'again';
            }
            // What isn't a choice any more may be a name or free text, which is never kept.
            if (split && !('why' in after) && !this.splits(after).includes(split)) {
                return 'again';
            }
            const kept = {
                versionId: target.versionId,
                day: night.day,
                split,
                datasetId: after.datasetId,
                takenAt,
                timeZone: night.timeZone,
                ...('why' in after
                    ? none(after.why)
                    : typeof outcome === 'function'
                      ? outcome(this.choices(after, split))
                      : outcome),
            };
            await this.ports.samples.record(kept);
            return isSettled(kept) ? 'settled' : 'again';
        });
    }

    /** Whether a split ran out of time on enough nights in a row not to be read again; a night nobody tried doesn't count. */
    private async tooSlow(of: SampleKey): Promise<boolean> {
        const states = of.split ? await this.ports.samples.statesBefore(of) : [];
        const last = states.slice(0, METRIC_SAMPLE_LIMITS.slowNights);
        return (
            states.includes('too_slow') ||
            (last.length === METRIC_SAMPLE_LIMITS.slowNights && last.every((state) => state === 'timed_out'))
        );
    }

    /** A level's figure now, whole or for each group of a split; undefined when it was stopped, `later` when it has to come back. */
    private async read(
        run: Run,
        target: Target,
        look: Extract<Look, { definition: MetricDefinition }>,
        split: string,
        starts: (at: number) => void,
    ): Promise<SampleOutcome | SplitRead | 'later' | undefined> {
        const { signal } = run;
        const { definition: def, ownerUserId: userId } = look;
        const [figureOf, scheduled] = await this.leaveFor(run, target.versionId, split, look);
        // Storing the audit entry may have taken a while: is there still the time, and is the split still a choice?
        if (split && !this.splits(await this.look(target)).includes(split)) {
            return 'later';
        }
        if (!this.mayRead(run)) {
            return undefined;
        }
        const at = this.now();
        starts(at);
        const query = metricQuery(def);
        const measures = query.measures ?? [];
        const names = new Set([...measures.map(({ name }) => name), split]);
        const { counts, ...counted } = rowCounts(measures, def.value!, names, [query.filter, query.source.verified]);
        const spec = {
            ...query,
            measures: [...measures, ...counts],
            ...(split ? { groupBy: [{ field: split }] } : {}),
            timeZone: run.timeZone,
        };
        let result: SpecResult;
        try {
            const told = figureMeasures(def, counted);
            const body = { spec, fresh: true };
            const answer = await this.ports.specs.run(
                { kind: 'user', userId, scheduled },
                body,
                'dashboard',
                at,
                undefined,
                told,
                signal,
            );
            // It is spent: reading this figure again takes an entry of its own.
            this.leave.delete(figureOf);
            if ('ok' in answer) {
                return none('failed');
            }
            result = answer;
        } catch (error) {
            if (signal.aborted) {
                // On an analytical table it goes on until its time limit: nothing starts beside it.
                this.busyUntil = this.now() + this.ports.specs.longestReadMs();
                return undefined;
            }
            const status = error instanceof DataError ? error.status : 500;
            if (status === 429) {
                if ((error as DataError).code !== 'dataspace.analytics_busy') {
                    run.full.add(target.table);
                } else if (this.saidBusy !== run.day) {
                    this.saidBusy = run.day;
                    this.ports.log(
                        `Metrics: analytical queries leave no room for samples of ${run.day}; trying again each minute.`,
                    );
                }
                return 'later';
            }
            return none(status === 504 ? 'timed_out' : 'failed');
        }
        const figure = (values: SpecResult['rows'][number]['values'] | undefined) =>
            readFigure(def.metric, 'balance', counted, values);
        if (!split) {
            return { state: 'taken', figure: figure(result.rows[0]?.values), groups: null };
        }
        if (result.truncated) {
            return none('too_many_groups');
        }
        const rows = result.rows.map(({ values }) => values);
        return (isChoice) => {
            const known = rows.filter((row) => isChoice(row[split] ?? null));
            const others = rows.filter((row) => !isChoice(row[split] ?? null));
            const other = addedUp(others, [...measures, ...counts]);
            if (others.length && !other) {
                return none('other_values');
            }
            const groups = [
                ...known.map((row) => ({ group: row[split] ?? null, ...figure(row) })),
                ...(others.length ? [{ group: null, other: true as const, ...figure(other) }] : []),
            ];
            return groups.length > METRIC_SAMPLE_LIMITS.groups
                ? none('too_many_groups')
                : { state: 'taken', figure: null, groups };
        };
    }
}
