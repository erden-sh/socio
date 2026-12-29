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
 * is read, and can't be a part of a new ratio.
 *
 * Archiving takes a metric out of use, not away: it can't be changed or named
 * by a new ratio, while what names a version of it still reads that version.
 * Its name stays its own, and its owner can restore it.
 */
import { RateLimits } from '@socio/foundation/http/rate-limits';
import { coded, type SpecProblem } from '@socio/shared/dataset-query/spec';
import { viaOf } from '@socio/shared/dataspace/write-via';
import {
    METRIC_API_LIMITS,
    METRIC_ROUTE_CODES,
    type CreateMetricBody,
    type MetricPin,
    type MetricProblem,
    type MetricResponse,
    type MetricRouteCode,
    type MetricSummary,
    type MetricValidation,
    type MetricVersion,
} from '@socio/shared/metrics/api';
import {
    canonicalJson,
    checkMetricDefinition,
    METRICS_SCHEMA,
    readMetricDefinition,
    type MetricDefinition,
} from '@socio/shared/metrics/definition';
import { checkMetricUnits, checkRatioParts, type MetricUnit, type ResolvedPart } from '@socio/shared/metrics/units';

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

import { liveProblems } from './checks.js';
import {
    type MetricBasis,
    MetricMoved,
    type MetricRepository,
    type StoredMetric,
    type StoredMetricVersion,
    type StoredMetricWithVersions,
} from './domain/repositories.js';
import { formulaKey } from './formula.js';

/** A refused request, answered as `{ error, code, … }` with `status`. */
export class MetricError extends Error {
    constructor(
        message: string,
        readonly status: 400 | 403 | 404 | 409 | 413 | 429,
        readonly code: MetricRouteCode,
        readonly extra: Record<string, unknown> = {},
    ) {
        super(message);
    }
}
const notFound = () => new MetricError('There is no such metric.', 404, METRIC_ROUTE_CODES.notFound);
const invalid = (problems: MetricProblem[]) =>
    new MetricError('This metric has problems.', 400, METRIC_ROUTE_CODES.invalid, { problems });

export interface MetricsPorts {
    repo: MetricRepository;
    /** Specs checked, run and described against live tables as a reader (`DataSpecs`). */
    specs: Pick<DataSpecsShape, 'validate' | 'declaredFields' | 'sources' | 'readsDataset'>;
    /**
     * Whether the reader can open a dashboard that uses this published version:
     * they may then read that version's definition without reading its data.
     * Asked for definitions only, never for figures. Without it, nobody may.
     */
    onDashboard?: (reader: DataReader, pin: MetricPin) => Promise<boolean>;
    now?: () => number;
}

/** One request's reader, with what was already looked up for them. */
interface Access {
    reader: DataReader;
    /** Whether they read a dataset now. */
    reads: (datasetId: string) => boolean;
    find: (name: string) => Promise<StoredMetricWithVersions | undefined>;
}

/** What a stored definition reads: a dataset, or a ratio's two parts. Nothing for one this server can't tell. */
function dataOf(definition: unknown): { dataset: string } | { parts: [MetricPin, MetricPin] } | undefined {
    const def = readMetricDefinition(definition);
    if (def?.kind === 'ratio') {
        return def.numerator && def.denominator ? { parts: [def.numerator, def.denominator] } : undefined;
    }
    const dataset = (definition as { source?: { dataset?: unknown } } | null)?.source?.dataset;
    return typeof dataset === 'string' ? { dataset } : undefined;
}
const definitionOf = (version: StoredMetricVersion | undefined): MetricDefinition | undefined => {
    const def = readMetricDefinition(version?.definition);
    return def && def.kind !== 'unsupported' ? def : undefined;
};
const isPublished = (version: Pick<StoredMetricVersion, 'publishedAt'>) => version.publishedAt !== null;

/** What a check is for, beyond the definition itself. */
interface CheckFor {
    /** The metric it changes. */
    of?: string;
}

export class Metrics {
    private now: () => number;
    private validations = new RateLimits(METRIC_API_LIMITS.validationsPerMinute, 60_000);

    constructor(private ports: MetricsPorts) {
        this.now = ports.now ?? (() => Date.now());
    }

    // Access -------------------------------------------------------------------

    private access(who: string | DataReader): Access {
        const reader = readerOf(who);
        const found = new Map<string, Promise<StoredMetricWithVersions | undefined>>();
        const find = (name: string) => {
            const metric = found.get(name) ?? this.ports.repo.get(name);
            found.set(name, metric);
            return metric;
        };
        return { reader, reads: this.reads(reader), find };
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
    private async sees(access: Access, metric: StoredMetric, version: StoredMetricVersion): Promise<boolean> {
        if (!isPublished(version) && access.reader.userId !== metric.ownerUserId) {
            return false;
        }
        const data = dataOf(version.definition);
        if (!data || 'dataset' in data) {
            return !!data && access.reads(data.dataset);
        }
        for (const pin of data.parts) {
            const part = await access.find(pin.metric);
            const pinned = part?.versions.find((v) => v.version === pin.version);
            const under = dataOf(pinned?.definition);
            // A ratio's parts read a dataset: one that doesn't isn't followed further.
            if (!under || 'parts' in under || !(await this.sees(access, part!, pinned!))) {
                return false;
            }
        }
        return true;
    }

    /** A metric with the versions the reader may read the definition of, else a 404. */
    private async visible(access: Access, name: string) {
        const { reader } = access;
        const metric = await access.find(name);
        const versions: StoredMetricVersion[] = [];
        for (const version of metric?.versions ?? []) {
            if (
                (await this.sees(access, metric!, version)) ||
                (isPublished(version) &&
                    (await this.ports.onDashboard?.(reader, { metric: name, version: version.version })))
            ) {
                versions.push(version);
            }
        }
        if (!metric || !versions.length) {
            throw notFound();
        }
        return { ...metric, versions };
    }

    // Reads --------------------------------------------------------------------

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
            const pinned = (await access.find(pin.metric))?.versions.find((v) => v.version === pin.version);
            const definition = definitionOf(pinned);
            const unit = definition && definition.kind !== 'ratio' && (await this.unitNow(access, pinned!));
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
        if (!now || canonicalJson(now) !== canonicalJson(version.unit)) {
            return { now };
        }
        const data = dataOf(version.definition);
        for (const pin of data && 'parts' in data ? data.parts : []) {
            const part = (await access.find(pin.metric))?.versions.find((v) => v.version === pin.version);
            // A percentage of amounts that no longer mean what they did is still a percentage.
            if (part && (await this.unitChange(access, part))) {
                return { now };
            }
        }
        return undefined;
    }

    /** A metric with the versions the reader sees, described by `version` or the newest published one, else the draft. */
    async read(who: string | DataReader, name: string, version?: number): Promise<MetricResponse> {
        const access = this.access(who);
        const { reader } = access;
        const metric = await this.visible(access, name);
        const shown =
            version === undefined
                ? (metric.versions.find(isPublished) ?? metric.versions[0]!)
                : metric.versions.find((v) => v.version === version);
        if (!shown) {
            throw notFound();
        }
        const unitChanged = (await this.sees(access, metric, shown)) && (await this.unitChange(access, shown));
        return {
            schema: METRICS_SCHEMA,
            metric: {
                ...this.summary(reader, metric, shown),
                definition: shown.definition,
                ...(unitChanged ? { unitChanged } : {}),
            },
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

    private summary(
        reader: DataReader,
        metric: StoredMetric & { versions: StoredMetricVersion[] },
        shown: StoredMetricVersion,
    ): MetricSummary {
        const def = readMetricDefinition(shown.definition);
        const owner = reader.userId === metric.ownerUserId;
        const draft = metric.versions.find((v) => !isPublished(v));
        return {
            metric: metric.name,
            label: def?.label ?? metric.name,
            meaning: def?.meaning ?? '',
            kind: def?.kind ?? 'unsupported',
            ...(def && 'basis' in def && def.basis ? { basis: def.basis } : {}),
            unit: shown.unit,
            version: shown.version,
            status: isPublished(shown) ? 'published' : 'draft',
            ownerUserId: metric.ownerUserId,
            ...(metric.archivedAt !== null ? { archivedAt: metric.archivedAt } : {}),
            // It counts a draft's saves too, which nobody else may know of.
            ...(owner ? { revision: metric.revision } : {}),
            ...(draft ? { draftVersion: draft.version } : {}),
            canEdit: owner && metric.archivedAt === null,
        };
    }

    // Checks -------------------------------------------------------------------

    /** Every problem of a definition as a save would list them; nothing is saved. */
    async validate(who: string | DataReader, input: unknown): Promise<MetricValidation> {
        const reader = readerOf(who);
        if (!this.validations.take(reader.userId)) {
            const max = METRIC_API_LIMITS.validationsPerMinute;
            throw new MetricError(
                `Too many metric checks: at most ${max} a minute. Wait a minute, then try again.`,
                429,
                METRIC_ROUTE_CODES.checkLimit,
                { max },
            );
        }
        const checked = checkMetricDefinition(input);
        if (!checked.ok) {
            return { ok: false, problems: checked.problems };
        }
        const { metric: name } = checked.definition;
        const own = await this.visible(this.access(reader), name).then(
            (metric) => metric.ownerUserId === reader.userId,
            () => false,
        );
        const { problems, unit } = await this.check(reader, checked.definition, own ? { of: name } : {});
        return problems.length || !unit ? { ok: false, problems } : { ok: true, problems: [], unit };
    }

    /** What keeps a definition of the right shape from being saved, or published, by this reader now; else its unit. */
    private async check(
        reader: DataReader,
        def: MetricDefinition,
        how: CheckFor,
    ): Promise<{ problems: SpecProblem[]; unit?: MetricUnit; basis: MetricBasis }> {
        const access = this.access(reader);
        const problems: SpecProblem[] = [];
        if (how.of === undefined ? await this.ports.repo.taken(def.metric) : def.metric !== how.of) {
            problems.push(
                how.of === undefined
                    ? this.nameTaken()
                    : coded('$.metric', 'metric_renamed', 'A metric keeps its name: what uses it names it.'),
            );
        }
        const fits =
            def.kind === 'ratio' ? await this.checkRatio(access, def) : liveProblems(this.ports.specs, reader, def);
        problems.push(...fits.problems);
        const except = how.of ?? def.metric;
        const key = formulaKey(def);
        const same = await this.ports.repo.withFormula(key, except);
        const seen = await this.firstSeen(access, same);
        if (seen) {
            problems.push(this.formulaTaken(seen));
        }
        const parts: MetricBasis['parts'] = [];
        for (const pin of def.kind === 'ratio' ? [def.numerator!, def.denominator!] : []) {
            const part = await access.find(pin.metric);
            if (part) {
                parts.push({ name: part.name, revision: part.revision });
            }
        }
        return { ...fits, problems, basis: { formula: { key, except, same }, parts } };
    }

    /** The same words whoever has it, seen or not: a name is the one thing the workspace shares. */
    private nameTaken() {
        return coded('$.metric', 'name_taken', 'This name can’t be used: choose another.');
    }

    private formulaTaken(name: string) {
        return coded('$', 'same_formula', `This is the same as "${name}". Use that one.`, { name });
    }

    /** The first of the metrics with a formula that the reader sees; one they can't see is never named, nor told of. */
    private async firstSeen(access: Access, all: MetricBasis['formula']['same']) {
        for (const same of all) {
            const metric = await access.find(same.metric);
            const version = metric?.versions.find((v) => v.version === same.version);
            if (version && (await this.sees(access, metric!, version))) {
                return same.metric;
            }
        }
        return undefined;
    }

    private async checkRatio(access: Access, def: MetricDefinition) {
        const problems: SpecProblem[] = [];
        const parts: { numerator?: ResolvedPart; denominator?: ResolvedPart } = {};
        for (const side of ['numerator', 'denominator'] as const) {
            const pin = def[side]!;
            const name = pin.metric;
            const metric = await access.find(name);
            const version = metric?.versions.find((v) => v.version === pin.version);
            const definition = definitionOf(version);
            if (!definition || !(await this.sees(access, metric!, version!))) {
                // `checkRatioParts` says there is none, whether it's missing or hidden.
                continue;
            }
            const at = `$.${side}`;
            if (metric!.archivedAt !== null) {
                problems.push(coded(at, 'part_archived', `"${name}" is archived: use another metric.`, { name }));
            }
            // A ratio has no unit of its own here; `checkRatioParts` refuses it as a part.
            const unit =
                definition.kind === 'ratio'
                    ? ({ unit: 'number' } as const)
                    : liveProblems(this.ports.specs, access.reader, definition).unit;
            const changed = unit && isPublished(version!) && (await this.unitChange(access, version!));
            if (!unit || changed) {
                problems.push(
                    coded(at, 'part_unfit', `"${name}" no longer fits its table: correct it first.`, { name }),
                );
            }
            parts[side] = { definition, version: pin.version, unit: unit ?? { unit: 'number' } };
        }
        const ratio = checkRatioParts(def, parts);
        problems.push(...ratio.problems);
        return { problems, ...(ratio.ok && !problems.length ? { unit: ratio.unit } : {}) };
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
        const made = await this.whileItHolds(async () => {
            const { problems, unit, basis } = await this.check(reader, checked.definition, {});
            if (problems.length || !unit) {
                throw invalid(problems);
            }
            return this.ports.repo.insert(
                { name, ownerUserId: writer.userId, createdFor: agent ? writer.userId : null },
                this.saved(writer, checked.definition, unit),
                { basis, ...(agent ? { agentDraftLimit: max } : {}) },
            );
        });
        if (made === 'taken') {
            throw invalid([this.nameTaken()]);
        }
        if (made === 'draft_limit') {
            throw new MetricError(
                `You already have ${max} draft metrics made by agents. Publish or archive some first, then try again.`,
                429,
                METRIC_ROUTE_CODES.draftLimit,
                { max },
            );
        }
        return this.read(reader, name);
    }

    /** A check and the write that relies on it, both again when something moved in between: the answer is then its new problems. */
    private async whileItHolds<T>(checkAndWrite: () => Promise<T>): Promise<T> {
        for (let tries = 1; ; tries++) {
            try {
                return await checkAndWrite();
            } catch (error) {
                if (!(error instanceof MetricMoved && error.why === 'basis')) {
                    throw error;
                }
                if (tries === 5) {
                    throw new MetricError(
                        'Someone changed this metric since you opened it. Read it again, then make your change.',
                        409,
                        METRIC_ROUTE_CODES.conflict,
                    );
                }
            }
        }
    }

    private saved(writer: DataWriter, definition: MetricDefinition, unit: MetricUnit) {
        return {
            definition,
            formula: formulaKey(definition),
            unit,
            savedBy: writer.userId,
            savedAt: this.now(),
            savedVia: writerVia(writer),
        };
    }
}
