/**
 * What `POST /dashboards/:id/explain` reads: the block's own plan
 * (`MetricPlan`) once more, whole instead of by its steps and splits, with a
 * count of the rows behind each measure. The figure and its parts are of one
 * query, and `mergeMetricResults` makes the figure as it makes the block's,
 * so they are the same number by the same rules.
 */
import { DASHBOARD_RUN_CODES } from '@socio/shared/dashboards/api';
import type { DashboardDefinition, ReadDefinition } from '@socio/shared/dashboards/definition';
import {
    EXPLAIN_LIMITS,
    type ExplainedField,
    type ExplainedFigure,
    type ExplainedLeftOut,
    type ExplainedQuery,
    type ExplainedRead,
    type ExplainedRows,
    type ExplainedWords,
} from '@socio/shared/dashboards/explain';
import { datedBy } from '@socio/shared/dashboards/explain-rows';
import type { MetricPlan, MetricRead } from '@socio/shared/dashboards/metric-expand';
import { mergeMetricResults, type ReadResult } from '@socio/shared/dashboards/metric-merge';
import { anyFilter, bothFilters, type MetricQueryForm } from '@socio/shared/dashboards/metric-refs';
import { resolveBlockQuery, type ParamValues, type ResolveContext } from '@socio/shared/dashboards/resolve';
import { addDays, isRolling, type ClosedRange } from '@socio/shared/dataset-query/dates';
import type { SpecCell, SpecColumn, SpecResult } from '@socio/shared/dataset-query/result';
import type { BaseMeasure, BehindAsked, FilterNode } from '@socio/shared/dataset-query/spec';
import type { FieldDisplay, ViewFile, ViewUser } from '@socio/shared/dataset-views/contract';
import { cellItems, formatCell } from '@socio/shared/dataset-views/format';
import { resolveTitleField, visibleFields } from '@socio/shared/dataset-views/presentation';
import { DATASET_VIEWS_SCHEMA } from '@socio/shared/dataset-views/schema';
import { exprMeasures, type MetricDefinition } from '@socio/shared/metrics/definition';
import { fitsQuery, readFigure } from '@socio/shared/metrics/figure';
import { keptRows } from '@socio/shared/metrics/query';
import type { RowsBehind } from '@socio/shared/metrics/rows-behind';
import type { AmountUnit, ResolvedPart } from '@socio/shared/metrics/units';

import type { DataReader, DataSpecsShape, DataTableViewsShape, RanStatement } from '../dataspace/contract.js';
import type { MetricStanding, UsedMetric } from '../metrics/contract.js';

import type { NotRun } from './metric-reads.js';
import type { DashboardRuns, RowPlace, RunHow } from './runs.js';

interface Explaining {
    def: ReadDefinition;
    values: ParamValues;
    ctx: ResolveContext;
    plan: MetricPlan;
    /** Its levels whose figure is a past one (`DashboardRuns.pastLevels`). */
    past: ReturnType<DashboardRuns['pastLevels']>;
    /** One row of the block alone. */
    place?: RowPlace | undefined;
    /** The block's query as it is written, for what it filters by. */
    query: MetricQueryForm;
    metric: string;
    used: UsedMetric;
}

export const explainedMetric = (standing: MetricStanding, { definition, unit }: ResolvedPart) => ({
    metric: definition.metric,
    version: standing.version,
    label: definition.label,
    meaning: definition.meaning,
    unit,
    ownerUserId: standing.ownerUserId,
});

/** `explainedMetric`, with its unit only for who reads its data. */
export function explainedWords(standing: MetricStanding, metric: ResolvedPart, reads: boolean): ExplainedWords {
    const { unit, ...words } = explainedMetric(standing, metric);
    return reads ? { ...words, unit } : words;
}

/** What a measure's column holds, by its field's settings. */
const unitOf = (column: SpecColumn | undefined): AmountUnit =>
    column?.kind === 'currency' && column.currency
        ? { unit: 'money', currency: column.currency, minorUnits: !!column.minorUnits }
        : { unit: column?.kind === 'percent' ? 'percent' : 'number' };

const wholeRow = (result: SpecResult): Readonly<Record<string, SpecCell>> =>
    result.totals ?? result.rows[0]?.values ?? {};
const countIn = (row: Readonly<Record<string, SpecCell>>, name: string | undefined) =>
    name === undefined ? null : Number(row[name] ?? 0);

/** `read` over everything the block shows, and by measure what counts its rows. */
function whole(read: MetricRead, measures: readonly BaseMeasure[], verified: FilterNode | undefined) {
    const { groupBy: _, time, ...query } = read.query as MetricRead['query'] & { time?: { field: unknown } };
    const own = (query.measures ?? []) as BaseMeasure[];
    const taken = new Set(own.map(({ name }) => name));
    // A sum has its count already (`rowCounts`), and a count is one. The others get one while there is room.
    const counted = new Map<string, string>(read.coarse ? [] : Object.entries(read.rows));
    const more: BaseMeasure[] = [];
    for (const { name, op, field: _field, ...of } of measures) {
        if (op === 'count') {
            counted.set(name, name);
        } else if (!counted.has(name)) {
            let count = `rows_of_${more.length + 1}`;
            while (taken.has(count)) {
                count += '_';
            }
            const one: BaseMeasure = { name: count, op: 'count', ...of };
            if (fitsQuery([...own, ...more, one], [query.filter, verified])) {
                more.push(one);
                counted.set(name, count);
            }
        }
    }
    return {
        counted,
        read: {
            ...read,
            query: { ...query, measures: [...own, ...more], ...(time ? { time: { field: time.field } } : {}) },
        } as MetricRead,
    };
}

/** A source's own filter counts toward its queries' limits too. */
const verifiedOf = (def: ReadDefinition, read: MetricRead) =>
    (def as DashboardDefinition).sources[read.query.source]?.verified as FilterNode | undefined;

/** What a row's field has to be for a measure to read an amount in it: text that is no number is neither. */
const isAmount = (field: string): FilterNode => ({
    any: [
        { field, op: 'lt', value: 0 },
        { field, op: 'gte', value: 0 },
    ],
});

/**
 * What counts the rows of a metric's figure: those a measure it is worked out from takes, with a value where that
 * measure reads one. Nothing when saying which takes more than a filter may have. `amounts`: only what a sum of
 * the field would read (`FigureMeasures.amounts`). `mixed`: its measures read in different ways, and a field of a
 * kind that can't be asked whether it is empty (a checkbox) fails the query.
 */
function countedRows({
    measures = [],
    value,
}: MetricDefinition): { of: Pick<BaseMeasure, 'field' | 'where'>; amounts: boolean; mixed: boolean } | undefined {
    const names = new Set(value === undefined ? [] : exprMeasures(value).map(({ name }) => name));
    const used = measures
        .filter(({ name }) => names.has(name))
        .map(({ op, field, where, verified }) => ({
            field,
            amounts: field !== undefined && op !== 'count' && op !== 'count_distinct',
            takes: [...(where ? [where] : []), ...(verified ? [verified] : [])],
        }));
    const [one] = used;
    const mixed = used.some(({ field, amounts }) => field !== one!.field || amounts !== one!.amounts);
    const each = used.map(({ field, amounts, takes }): FilterNode[] => [
        ...takes,
        ...(!mixed || field === undefined ? [] : [amounts ? isAmount(field) : { field, op: 'is_not_empty' as const }]),
    ]);
    const all = !each.length || each.some((takes) => !takes.length);
    const where = all ? undefined : anyFilter(each.map((takes) => ({ all: takes })));
    if (!all && !where) {
        return undefined;
    }
    const field = mixed ? undefined : one?.field;
    return {
        of: { ...(field === undefined ? {} : { field }), ...(where ? { where } : {}) },
        amounts: !mixed && !!one?.amounts,
        mixed,
    };
}

/** The reads a figure of a block is made of: its own, or the two a ratio divides, in that order. */
export const readsBehind = ({ figures, reads }: MetricPlan, metric: string): MetricRead[] => {
    const figure = figures.find((one) => one.metric === metric)!;
    return ('read' in figure ? [figure.read] : [figure.numerator, figure.denominator]).map((place) => reads[place]!);
};

/** A column of numbers that names a row rather than measures it: "order_number", "invoice_no". */
const NUMBERED = /(^|[_\s])(number|num|no|nr|code|ref|reference)$/i;

/**
 * What tells rows apart that share a title: the first column, as the view shows them, in which each says something
 * else. A text, or a number that is called one; undefined when only their key does, or nothing.
 */
function tellsApart(
    visible: readonly FieldDisplay[],
    texts: (field: FieldDisplay) => string[],
): FieldDisplay | undefined {
    return visible
        .filter(({ isKey, kind, field }) => !isKey && (kind === 'text' || (kind === 'number' && NUMBERED.test(field))))
        .find((one) => {
            const all = texts(one);
            return all.every(Boolean) && new Set(all).size === all.length;
        });
}

/** A column of text that says who a row is about: "customer", "client_name". */
const NAMES_WHO =
    /(^|[_\s])(customer|client|buyer|company|contact|supplier|vendor|cliente|proveedor|empresa)([_\s](name|nombre))?$/i;

/** Who a row is about, by the first column the view shows that says it for any of `rows`. */
const whoOf = (shown: readonly FieldDisplay[], has: (field: FieldDisplay) => boolean) =>
    shown.find(
        (one) =>
            !one.isKey &&
            (one.kind === 'person' || one.kind === 'people' || (one.kind === 'text' && NAMES_WHO.test(one.field))) &&
            has(one),
    );

/** Kinds whose stored value is what people read, so that two alike are one. */
const ALIKE: readonly string[] = ['text', 'select', 'person', 'email', 'phone', 'url'];
/** The most dates of a table looked at for one that all its rows have. */
const MOST_DATES = 5;

/**
 * The view of the table this person used last, and what the query is to decide over all the rows by it
 * (`BehindAsked`): a level's go by the first of its dates that all of them have, the oldest first.
 */
export function rowsShown(
    views: Pick<DataTableViewsShape, 'list' | 'get'> | undefined,
    who: DataReader,
    { definition }: ResolvedPart,
) {
    const { dataset, table } = definition.source as { dataset: string; table: string };
    if (!views) {
        return { fields: [], visible: [], decide: {} };
    }
    const { lastUsedViewId } = views.list(who, dataset, table, DATASET_VIEWS_SCHEMA);
    const used = views.get(who, dataset, table, lastUsedViewId, DATASET_VIEWS_SCHEMA);
    const fields = used.fields.filter((one) => !one.missing);
    const { view } = used;
    const visible = visibleFields(view, fields).map((name) => fields.find(({ field }) => field === name)!);
    const titled = resolveTitleField(view, fields);
    const called = fields.find((one) => one.field === titled && !one.isKey);
    const oldest = visible.filter(({ kind }) => kind === 'date' || kind === 'datetime').slice(0, MOST_DATES);
    const decide: BehindAsked =
        definition.kind !== 'balance' || definition.time
            ? {}
            : {
                  ...(oldest.length ? { oldest: oldest.map(({ field }) => field) } : {}),
                  ...(called && ALIKE.includes(called.kind) ? { same: called.field } : {}),
              };
    return { fields, visible, called, decide };
}

/**
 * The rows as they are shown: each by its title in the view of the table this person used last, else by its key.
 * Where several have one title, by what tells them apart, with that title beside it.
 */
export function explainedRows(
    views: Pick<DataTableViewsShape, 'fileNames'> | undefined,
    who: DataReader,
    { definition }: ResolvedPart,
    { rows, total, truncated, by, same, users, timeZone, at }: RowsBehind,
    { fields, visible, called }: ReturnType<typeof rowsShown>,
): ExplainedRows {
    const { dataset, table } = definition.source as { dataset: string; table: string };
    const field = definition.time?.field;
    const dateFields = field === undefined ? [] : typeof field === 'string' ? [field] : field.coalesce;
    const shown = ({ field, label, kind, fallback, settings }: FieldDisplay): ExplainedField => ({
        ...{ field, label, kind, fallback, settings },
    });
    const key = fields.filter((one) => one.isKey);
    const fileIds = called?.kind === 'file' ? rows.flatMap(({ values }) => cellItems(values[called.field])) : [];
    const words = {
        timeZone,
        users: (users ?? {}) as Record<string, ViewUser>,
        files: (fileIds.length
            ? views!.fileNames(who, dataset, table, [...new Set(fileIds.map(String))])
            : {}) as Record<string, ViewFile>,
    };
    // As it is shown: an empty list, or what no client can show, names nothing.
    const textOf = (values: Record<string, SpecCell>, one: FieldDisplay) =>
        (values[one.field] ?? null) === null ? '' : formatCell(values[one.field], one, words).trim();
    const names = called ? rows.flatMap(({ values }) => textOf(values, called) || []) : [];
    const repeats = new Set(names).size < names.length;
    /** A number that names a row is shown as it is, not as an amount. */
    const nameOf = (values: Record<string, SpecCell>, one: FieldDisplay) =>
        one.kind === 'number' ? String(values[one.field] ?? '') : textOf(values, one);
    const apart = repeats ? tellsApart(visible, (one) => rows.map(({ values }) => nameOf(values, one))) : undefined;
    // Without a column or a key that tells them apart, a title that repeats is all there is.
    const named = repeats && (apart || key.length) ? called : undefined;
    const title = named ? apart : called;
    // One that all of them have says nothing of any: all there are, not only those given.
    const alike = same || (!truncated && names.length === rows.length && new Set(names).size === 1);
    const also = named && !alike ? named : undefined;
    const about = whoOf(
        visible.filter((one) => one !== title && one !== also),
        (one) => rows.some(({ values }) => textOf(values, one) !== ''),
    );
    const own = dateFields.flatMap((name) => fields.find((one) => one.field === name) ?? []);
    const since = by === undefined ? undefined : fields.find(({ field }) => field === by);
    const dates = since ? [since] : own;
    const people = new Set<string>();
    const files = new Set<string>();
    const listed = rows.map(({ values, brings, counted }) => {
        const names = [
            ...(title && textOf(values, title) ? [title] : key),
            ...(also ? [also] : []),
            ...(about ? [about] : []),
        ];
        const date = datedBy(dates, values);
        for (const { field, kind } of names) {
            const named = kind === 'person' || kind === 'people' ? people : kind === 'file' ? files : undefined;
            cellItems(named && values[field]).forEach((id) => named!.add(String(id)));
        }
        const columns = [...names, ...(date ? [date] : [])].map((one) => one.field);
        return { values: Object.fromEntries(columns.map((name) => [name, values[name] ?? null])), brings, counted };
    });
    const known = Object.entries(users ?? {}).filter(([id]) => people.has(id));
    return {
        status: 'ok',
        ...(title ? { title: shown(title) } : {}),
        ...(named && title === apart && title?.kind === 'number' ? { numbered: true as const } : {}),
        ...(also ? { also: shown(also) } : {}),
        key: key.map(shown),
        ...(about ? { about: shown(about) } : {}),
        dates: dates.map(shown),
        ...(since ? { oldestFirst: true as const } : {}),
        rows: listed,
        ...(total ? { total } : {}),
        truncated,
        ...(known.length ? { users: Object.fromEntries(known) } : {}),
        ...(files.size ? { files: views!.fileNames(who, dataset, table, [...files]) } : {}),
        timeZone,
        at,
    };
}

/** A row's own figure of a level's past, as its block read it: nothing can work it out again. */
const levelIn = ({ parent, levels }: RowPlace, i: number) => ({
    status: 'ok' as const,
    result: { ...parent, columns: [], rows: [], totals: null, total: levels.get(i)! },
});
const daysIn = ({ from, to }: ClosedRange, today: string) => ({ from, to, partial: from <= today && today <= to });

/** The statement one read of the figure is worked out by: `explainFigure`'s own, which this runs or finds kept. */
export async function explainedQuery(
    runs: Pick<DashboardRuns, 'query'>,
    { def, values, ctx, plan, place, metric }: Pick<Explaining, 'def' | 'values' | 'ctx' | 'plan' | 'place' | 'metric'>,
    { definition }: ResolvedPart,
    at: 0 | 1,
    who: DataReader,
    how: RunHow,
): Promise<ExplainedQuery | NotRun> {
    const own = readsBehind(plan, metric)[at]!;
    const { read } = whole(own, definition.measures ?? [], verifiedOf(def, own));
    let ran: RanStatement | undefined;
    const answer = await runs.query(who, def, read.query, values, ctx, how, {
        figure: read.figure,
        ...(place ? { exact: place.exact[plan.reads.indexOf(own)]! } : {}),
        onStatement: (statement) => (ran = statement),
    });
    if (answer.status !== 'ok') {
        return answer;
    }
    return ran ? { status: 'ok', ...ran } : { status: 'error', code: DASHBOARD_RUN_CODES.queryFailed };
}

/** The fields a metric's rows are dated by, in the order they are tried; none for a level. */
const datesOf = ({ time }: MetricDefinition): string[] =>
    time ? (typeof time.field === 'string' ? [time.field] : time.field.coalesce) : [];

export async function explainFigure(
    runs: Pick<DashboardRuns, 'query'>,
    specs: Pick<DataSpecsShape, 'sources' | 'declaredFields'>,
    who: DataReader,
    { def, values, ctx, plan, past, place: row, query, metric, used }: Explaining,
    how: RunHow,
): Promise<ExplainedFigure | NotRun> {
    const figure = plan.figures.find((one) => one.metric === metric)!;
    const { definition, parts } = used.metric;
    const mine: Array<{ place: number; part: ResolvedPart; standing: MetricStanding }> =
        'read' in figure
            ? [{ place: figure.read, part: used.metric, standing: used.standing }]
            : [
                  { place: figure.numerator, part: parts!.numerator, standing: used.parts[0]! },
                  { place: figure.denominator, part: parts!.denominator, standing: used.parts[1]! },
              ];
    // The block's other metrics too: whether they have rows decides whether this one, without any, is 0.
    const wholes = plan.reads.map((read, i) =>
        whole(read, mine.find(({ place }) => place === i)?.part.definition.measures ?? [], verifiedOf(def, read)),
    );
    const ask = (read: MetricRead, i: number) =>
        runs.query(who, def, read.query, values, ctx, how, {
            figure: read.figure,
            ...(row ? { exact: row.exact[i]! } : {}),
        });
    const answers = await Promise.all(
        wholes.map(({ read }, i) => (!past.has(i) ? ask(read, i) : row ? levelIn(row, i) : past.get(i)!())),
    );
    const refused = answers.filter((answer) => answer.status !== 'ok');
    if (refused.length) {
        return refused.find(({ status }) => status === 'no_access') ?? refused[0]!;
    }
    /** A read's figure from its row here; the block had no such row of an `absent` one. */
    const figureIn = (read: MetricRead, values: Readonly<Record<string, SpecCell>>, i: number) => {
        const absent = row?.absent.get(i);
        return readFigure(read.metric, read.kind, read, absent ? undefined : values, absent?.truncated);
    };
    const results = answers.flatMap((answer, i): ReadResult[] => {
        if (answer.status !== 'ok') {
            return [];
        }
        const absent = !past.has(i) && row?.absent.has(i);
        return [
            absent
                ? {
                      ...answer.result,
                      rows: [],
                      totals: null,
                      total: { values: {}, figure: figureIn(plan.reads[i]!, {}, i) },
                  }
                : answer.result,
        ];
    });

    /**
     * The rows each exclusion leaves out of what the block shows, without those that one before it did, nor those the
     * figure wouldn't count anyway: a payment left out as a test is none of the refunds that are missing.
     */
    const leftOutOf = async (
        read: MetricRead,
        part: ResolvedPart,
        place: number,
    ): Promise<ExplainedLeftOut[] | NotRun> => {
        const out: ExplainedLeftOut[] = [];
        const exclude = part.definition.exclude ?? [];
        const rows = countedRows(part.definition);
        for (const [i, { label, when }] of exclude.entries()) {
            const first = bothFilters(when, keptRows(exclude.slice(0, i)).filter);
            const both = first.tooLong ? first : bothFilters(first.filter, query.filter);
            const { measures } = read.query as unknown as { measures: BaseMeasure[] };
            let name = 'left_out';
            while (measures.some((one) => one.name === name)) {
                name += '_';
            }
            const counting: BaseMeasure[] = [...measures, { name, op: 'count', ...rows?.of }];
            // More than one query may ask for, or too many exclusions to count each.
            if (
                both.tooLong ||
                !rows ||
                i >= EXPLAIN_LIMITS.leftOut ||
                !fitsQuery(counting, [both.filter, verifiedOf(def, read)])
            ) {
                out.push({ label, rows: null, value: null });
                continue;
            }
            const counted = {
                ...read,
                query: { ...read.query, measures: counting, filter: both.filter! },
                figure: rows.amounts
                    ? { ...read.figure, amounts: [...(read.figure.amounts ?? []), name] }
                    : read.figure,
            };
            const answer = await ask(counted, place);
            if (answer.status === 'error' && rows.mixed) {
                out.push({ label, rows: null, value: null });
                continue;
            }
            if (answer.status !== 'ok') {
                return answer;
            }
            const row = wholeRow(answer.result);
            const { value } = readFigure(read.metric, read.kind, read, row);
            out.push({ label, rows: countIn(row, name), value });
        }
        return out;
    };

    /** Whether the figure may count rows dated after `today`, in dates that go on until `to`. */
    const countsLater = async (today: string, to: string): Promise<boolean> => {
        const later = { between: [addDays(today, 1), to] as [string, string] };
        const found = await Promise.all(
            mine.map(async ({ place, part }) => {
                const read = plan.reads[place]!;
                if (read.kind === 'balance') {
                    return false;
                }
                const rows = countedRows(part.definition);
                const where = rows?.of.where;
                const measures: BaseMeasure[] = [{ name: 'later', op: 'count', ...(where ? { where } : {}) }];
                if (
                    !rows ||
                    !fitsQuery(measures, [read.query.filter as FilterNode | undefined, verifiedOf(def, read)])
                ) {
                    return true;
                }
                const {
                    groupBy: _,
                    time,
                    ...query
                } = wholes[place]!.read.query as MetricRead['query'] & {
                    time?: unknown;
                };
                const answer = await ask(
                    { ...read, query: { ...query, time, measures, window: later }, figure: {} } as MetricRead,
                    place,
                );
                return answer.status !== 'ok' || countIn(wholeRow(answer.result), 'later') !== 0;
            }),
        );
        return found.includes(true);
    };

    const names = new Map(specs.sources(who).map(({ id, name }) => [id, name]));
    /** The labels of a metric's date fields, as whoever reads the figure finds them on the data. */
    const dateLabels = mine.map(({ part: { definition } }) => {
        const { dataset, table } = definition.source as { dataset: string; table: string };
        const by = datesOf(definition);
        const labeled = (by.length && names.has(dataset) ? specs.declaredFields(who, dataset, table) : []).flatMap(
            ({ column, label }) => (label && by.includes(column) ? [[column, label] as const] : []),
        );
        return labeled.length ? { dateLabels: Object.fromEntries(labeled) } : {};
    });
    const reads: ExplainedRead[] = [];
    for (const [i, { place, part, standing }] of mine.entries()) {
        const { read, counted } = wholes[place]!;
        const result: ReadResult = results[place]!;
        const { source, measures = [] } = part.definition;
        // A plugin's source has no metrics yet (`metricQuery`).
        const { dataset, table } = source as { dataset: string; table: string };
        const of = {
            ...explainedMetric(standing, part),
            kind: read.kind,
            arithmetic: read.value,
            data: { dataset, name: names.get(dataset) ?? dataset, table },
            datedBy: datesOf(part.definition),
            ...dateLabels[i],
            definition: part.definition,
        };
        if (past.has(place)) {
            // Its table says only what it is now: nothing of that is counted beside a figure from another day.
            const { figure: kept, note, sample } = result.total!;
            reads.push({
                ...of,
                recorded: sample ?? { notSampled: note && 'notSampled' in note ? note.notSampled : {} },
                value: kept!.value,
                ...(kept!.why ? { empty: kept!.why } : {}),
                ...(kept!.missing ? { missing: kept!.missing } : {}),
                measures: [],
                leftOut: [],
            });
            continue;
        }
        const leftOut = await leftOutOf(read, part, place);
        if (!Array.isArray(leftOut)) {
            return leftOut;
        }
        const row = wholeRow(result);
        const { value, why, missing } = figureIn(read, row, place);
        reads.push({
            ...of,
            value,
            ...(why ? { empty: why } : {}),
            ...(missing ? { missing } : {}),
            measures: measures.map(({ name, op }) => ({
                name,
                op,
                value: row[name] ?? null,
                unit: unitOf(result.columns.find((column) => column.name === name)),
                rows: countIn(row, counted.get(name)),
            })),
            leftOut,
        });
    }

    const { compare: _, bucket: _bucket, ...rest } = plan;
    const merged = mergeMetricResults(
        { ...rest, reads: wholes.map(({ read }) => read), splits: [], sort: [] },
        results.map((result) => ({ ...result, totals: wholeRow(result) })),
    );
    const narrowed = query.filter
        ? resolveBlockQuery(
              def as DashboardDefinition,
              { source: plan.reads[0]!.query.source, filter: query.filter },
              values,
              ctx,
          )
        : undefined;
    const { totalsEmpty, totalsMissing } = merged;
    /** One of the block's periods has dates of its own, which end with the period. */
    const ofPeriod = !!merged.window && !!row?.days;
    const dates = ofPeriod ? daysIn(row!.days!, merged.today) : merged.window;
    // Chosen dates may end after today. Until then the days so far are all it counts, unless rows are dated ahead;
    // and a level's past is of a day of its own.
    const soFar =
        !!dates?.partial &&
        merged.today < dates.to.slice(0, 10) &&
        !mine.some(({ place }) => past.has(place)) &&
        !(await countsLater(merged.today, dates.to.slice(0, 10)));
    const window = dates && soFar ? { ...dates, to: merged.today } : dates;
    return {
        status: 'ok',
        value: merged.totals?.[metric] ?? null,
        ...(totalsEmpty?.[metric] ? { empty: totalsEmpty[metric] } : {}),
        ...(totalsMissing?.[metric] ? { missing: totalsMissing[metric] } : {}),
        ...(merged.amountsUnchecked?.includes(metric) ? { amountsUnchecked: true as const } : {}),
        range: window
            ? {
                  from: window.from,
                  to: window.to,
                  ...(window.partial ? { partial: true as const } : {}),
                  ...(!ofPeriod && isRolling(merged.window!.label) ? { rolling: true as const } : {}),
              }
            : null,
        ...(reads.some(({ kind, recorded }) => kind === 'balance' && !recorded) ? { asOf: merged.today } : {}),
        timeZone: merged.timeZone,
        ...(reads.some(({ recorded }) => recorded) ? { recordedZone: ctx.workspaceTimeZone } : {}),
        ...(narrowed?.ok && narrowed.spec.filter ? { filter: narrowed.spec.filter } : {}),
        reads,
        ...(definition.kind === 'ratio' ? { definition } : {}),
        at: merged.at,
    };
}
