/**
 * Metrics: what a number means, defined once for the workspace. Definitions
 * are the shared contract's (`@socio/shared/metrics/definition`); this service
 * decides who sees them.
 *
 * Who:
 * - A published version is read by whoever reads its data: its dataset, or
 *   both parts of a ratio. Each version is decided on its own, since a new one
 *   may read another dataset.
 * - A draft is seen only by the metric's owner: who made it, or whom an agent
 *   or a socio made it for. They too have to read its data.
 * - What someone can't see is answered as what isn't there.
 *
 * Versions: a new meaning (`meaningChanged`) is a new version, and a published
 * one never changes its meaning. A wording edit of it is one more save of the
 * same version (`metric_revisions`), so the words before stay in its history.
 *
 * Units: a save records what its figures are in, since a column's settings can
 * change under it. A version whose columns now say something else says so when it
 * is read.
 */
import { viaOf } from '@socio/shared/dataspace/write-via';
import {
    METRIC_ROUTE_CODES,
    type MetricPin,
    type MetricResponse,
    type MetricRouteCode,
    type MetricSummary,
    type MetricVersion,
} from '@socio/shared/metrics/api';
import {
    canonicalJson,
    METRICS_SCHEMA,
    readMetricDefinition,
    type MetricDefinition,
} from '@socio/shared/metrics/definition';
import { checkMetricUnits, checkRatioParts, type MetricUnit, type ResolvedPart } from '@socio/shared/metrics/units';

import { readerOf, type DataReader, type DataSpecsShape } from '../dataspace/contract.js';

import {
    type MetricRepository,
    type StoredMetric,
    type StoredMetricVersion,
    type StoredMetricWithVersions,
} from './domain/repositories.js';

/** A refused request, answered as `{ error, code, … }` with `status`. */
export class MetricError extends Error {
    constructor(
        message: string,
        readonly status: 404,
        readonly code: MetricRouteCode,
        readonly extra: Record<string, unknown> = {},
    ) {
        super(message);
    }
}
const notFound = () => new MetricError('There is no such metric.', 404, METRIC_ROUTE_CODES.notFound);

export interface MetricsPorts {
    repo: MetricRepository;
    /** What a reader reaches, and what its columns were said to hold (`DataSpecs`). */
    specs: Pick<DataSpecsShape, 'declaredFields' | 'sources' | 'readsDataset'>;
    /**
     * Whether the reader can open a dashboard that uses this published version:
     * they may then read that version's definition without reading its data.
     * Asked for definitions only, never for figures. Without it, nobody may.
     */
    onDashboard?: (reader: DataReader, pin: MetricPin) => Promise<boolean>;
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

export class Metrics {
    constructor(private ports: MetricsPorts) {}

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
}
