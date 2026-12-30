/**
 * A dashboard's metric beside its newer version, for who decides whether the
 * dashboard moves to it: the same figures by both definitions, and what the
 * definitions count differently. Nothing here saves anything: moving is a save
 * of the dashboard with the other version in its `metrics`.
 */
import { z } from 'zod';

import type { BaseMeasure, MeasureExpr } from '../dataset-query/spec.js';
import {
    canonicalJson,
    exprMeasures,
    metricName,
    type MetricDefinition,
    type MetricKind,
} from '../metrics/definition.js';
import type { MetricUnit, ResolvedPart } from '../metrics/units.js';

import type { BlockAnswer } from './api.js';
import type { DASHBOARDS_SCHEMA } from './definition.js';
import type { MetricQueryForm } from './metric-refs.js';
import { paramValues } from './params.js';

/** The most figures compared of one metric: each is read twice, and a person has so many reads a minute. */
export const COMPARED_FIGURES = 8;

export const compareVersionsBody = z.object({ metric: metricName, params: paramValues.optional() }).strict();
export type CompareVersionsBody = z.infer<typeof compareVersionsBody>;

/** A thing the newer definition says otherwise. */
export type VersionChange =
    | { what: 'label' | 'meaning'; from: string; to: string }
    | { what: 'kind'; from: MetricKind; to: MetricKind }
    | { what: 'unit'; from: MetricUnit; to: MetricUnit }
    /** Another table, each with its dataset's name. */
    | { what: 'table'; from: ReadTable; to: ReadTable }
    /** The date it counts on: a field, or the first of several that has one. */
    | { what: 'date'; from: string[]; to: string[] }
    | { what: 'figure'; from: Counted; to: Counted }
    /** By label; `changed`: one of that name that leaves out other rows now. */
    | { what: 'leaves_out'; added: string[]; removed: string[]; changed: string[] }
    /** The fields it may be split by. */
    | { what: 'splits'; added: string[]; removed: string[] }
    /** One of a ratio's two: what it divides (0), or by what (1). */
    | { what: 'part'; place: 0 | 1; from: ComparedPart; to: ComparedPart };
export interface ReadTable {
    dataset: string;
    table: string;
}
export interface Counted {
    value: MeasureExpr;
    measures: BaseMeasure[];
}
export interface ComparedPart {
    metric: string;
    label: string;
    version: number;
}

export interface ComparedVersion {
    version: number;
    label: string;
    meaning: string;
    /** Absent for a version whose data the person can't read: its figures say so, and nothing says how it counts. */
    unit?: MetricUnit;
    /**
     * Of a level the dashboard shows over dates, or a ratio with one: the first day with a figure recorded by this
     * version. Null when no night has been; it shows nothing of the days before.
     */
    recordedFrom?: string | null;
}

/** One figure of the dashboard by both versions: over the dates and rows of the blocks named, whole. */
export interface ComparedFigure {
    /** `detail`: of what the block's rows open to, over all of them. */
    blocks: Array<{ block: string; detail?: true }>;
    /** Each as a tile of it would be answered (`tileFigure`). */
    from: BlockAnswer;
    to: BlockAnswer;
}

export interface VersionComparison {
    metric: string;
    from: ComparedVersion;
    to: ComparedVersion;
    /** Absent where the person can't read the data of the version used: they aren't told what that one counts. */
    changes?: VersionChange[];
    figures: ComparedFigure[];
    /** How many other figures of it the dashboard shows. */
    more: number;
    /** The data changed each time while both were read: what is between the figures isn't only the definition's. */
    unsteady?: true;
    /** The dashboard's ratios with it as a part at another version (`uses`), and stay on that one. */
    ratios: Array<{ metric: string; label: string; uses: number }>;
    at: number;
}

export interface CompareVersionsResponse {
    schema: typeof DASHBOARDS_SCHEMA;
    /** The dashboard's version that was read. */
    version: number;
    /** Null when the dashboard has no newer version of the metric to move to any more. */
    comparison: VersionComparison | null;
}

/** What each figure of `metric` in `blocks` is over, each once and whole: its dates and its filter, no steps or splits. */
export function comparedQueries(
    queries: ReadonlyArray<{ block: string; path: ReadonlyArray<string | number>; query: MetricQueryForm }>,
    metric: string,
): Array<{ blocks: ComparedFigure['blocks']; query: MetricQueryForm }> {
    const found = new Map<string, { blocks: ComparedFigure['blocks']; query: MetricQueryForm }>();
    for (const { block, path, query: written } of queries) {
        const { window, filter } = written;
        if (written.metric !== metric && !written.metrics?.includes(metric)) {
            continue;
        }
        const query = { metric, ...(window ? { window } : {}), ...(filter ? { filter } : {}) };
        const key = canonicalJson(query);
        const same = found.get(key) ?? { blocks: [] as ComparedFigure['blocks'], query };
        same.blocks.push({ block, ...(path.includes('detail', 2) ? { detail: true as const } : {}) });
        found.set(key, same);
    }
    return [...found.values()];
}

/** What a level counts now is all a dashboard shows of it without dates. */
export const showsDates = (queries: ReadonlyArray<{ query: MetricQueryForm }>): boolean =>
    queries.some(({ query }) => query.window !== undefined);

type Versioned = ResolvedPart & { parts?: { numerator: ResolvedPart; denominator: ResolvedPart } };

/** What `to` says that `from` doesn't, in the order a person asks it. `named`: a dataset's name. */
export function versionChanges(from: Versioned, to: Versioned, named: (dataset: string) => string): VersionChange[] {
    const [before, after] = [from.definition, to.definition];
    const changes: VersionChange[] = [];
    const differ = (a: unknown, b: unknown) => canonicalJson(a ?? null) !== canonicalJson(b ?? null);
    for (const what of ['label', 'meaning'] as const) {
        if (before[what] !== after[what]) {
            changes.push({ what, from: before[what], to: after[what] });
        }
    }
    if (before.kind !== after.kind) {
        changes.push({ what: 'kind', from: before.kind, to: after.kind });
    }
    if (differ(from.unit, to.unit)) {
        changes.push({ what: 'unit', from: from.unit, to: to.unit });
    }
    const partsOf = ({ parts }: Versioned) =>
        parts &&
        [parts.numerator, parts.denominator].map(({ definition: { metric, label }, version }) => ({
            metric,
            label,
            version,
        }));
    const [mine, theirs] = [partsOf(from), partsOf(to)];
    if (mine && theirs) {
        ([0, 1] as const).forEach((place) => {
            const [was, is] = [mine[place]!, theirs[place]!];
            if (was.metric !== is.metric || was.version !== is.version) {
                changes.push({ what: 'part', place, from: was, to: is });
            }
        });
    }
    // One of the two divides: what is left to tell is of tables it doesn't read itself.
    if (before.kind === 'ratio' || after.kind === 'ratio') {
        return changes;
    }
    const [was, is] = [countedBy(before, named), countedBy(after, named)];
    if (differ(was.table, is.table)) {
        changes.push({ what: 'table', from: was.table, to: is.table });
    }
    if (differ(was.date, is.date)) {
        changes.push({ what: 'date', from: was.date, to: is.date });
    }
    if (differ(was.figure, is.figure)) {
        changes.push({ what: 'figure', from: was.figure, to: is.figure });
    }
    const left = leftOutChange(before, after);
    if (left.added.length || left.removed.length || left.changed.length) {
        changes.push({ what: 'leaves_out', ...left });
    }
    const [had, has] = [before.dimensions ?? [], after.dimensions ?? []];
    const splits = { added: has.filter((d) => !had.includes(d)), removed: had.filter((d) => !has.includes(d)) };
    if (splits.added.length || splits.removed.length) {
        changes.push({ what: 'splits', ...splits });
    }
    return changes;
}

function countedBy({ source, time, measures = [], value }: MetricDefinition, named: (dataset: string) => string) {
    const { dataset, table } = source as { dataset: string; table: string };
    const used = new Set(value === undefined ? [] : exprMeasures(value).map(({ name }) => name));
    return {
        table: { dataset: named(dataset), table },
        date: !time ? [] : typeof time.field === 'string' ? [time.field] : time.field.coalesce,
        // A measure it doesn't use changes nothing it counts.
        figure: { value: value!, measures: measures.filter(({ name }) => used.has(name)) },
    };
}

/** By the rows each leaves out: another label for the same ones is no change. */
function leftOutChange({ exclude: before = [] }: MetricDefinition, { exclude: after = [] }: MetricDefinition) {
    const missing = (from: typeof before, among: typeof before) => {
        const rows = new Set(among.map(({ when }) => canonicalJson(when)));
        return from.filter(({ when }) => !rows.has(canonicalJson(when))).map(({ label }) => label);
    };
    const [gone, come] = [missing(before, after), missing(after, before)];
    return {
        added: come.filter((label) => !gone.includes(label)),
        removed: gone.filter((label) => !come.includes(label)),
        changed: come.filter((label) => gone.includes(label)),
    };
}
