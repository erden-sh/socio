/**
 * Running a dashboard (CB-452, build step 12c): each block's query and
 * each check's sides, as the viewer, through the data space's spec runner
 * (`DataSpecs.run`, one cache and one per-viewer rate with
 * `POST /api/data/specs/run`). Seeing a dashboard never grants its data:
 * a source the viewer can't read answers `no_access` for its blocks, and
 * a check with such a side is `unknown`, never `pass`.
 *
 * A query with a `window` and comparison `windows` runs as the two specs
 * the server takes (`runSpecs`); their columns (`net`, then
 * `net:previous_year`) come back as one result, rows matched by their
 * groups.
 */
import { DataError } from '@socio/foundation/dataspace/data-error';
import { blockErrorCode, DASHBOARD_RUN_CODES, type BlockAnswer } from '@socio/shared/dashboards/api';
import { columnOf, tableRowKey } from '@socio/shared/dashboards/blocks';
import {
    bindingRefs,
    type DashboardCheck,
    type DashboardDefinition,
    type ReadDefinition,
} from '@socio/shared/dashboards/definition';
import { evaluateCheck, type CheckFigures, type DashboardCheckResult } from '@socio/shared/dashboards/evaluate';
import {
    blockSource,
    checkQuery,
    resolveBlockQuery,
    runSpecs,
    wholeWindow,
    type ParamValues,
    type ResolveContext,
    type SourceQuery,
} from '@socio/shared/dashboards/resolve';
import { bucketsOf } from '@socio/shared/dataset-query/dates';
import type { SpecCell, SpecColumn, SpecResult, SpecRow } from '@socio/shared/dataset-query/result';
import type { DateBucket } from '@socio/shared/dataset-query/spec';
import { ianaTimeZone } from '@socio/shared/time-zone';

import type { DataReader, DataSpecsShape } from '../dataspace/contract.js';

/** How many of one run's queries go to the runner at once. */
const PARALLEL = 4;

/** What a query answered: a result, or why there is none. */
type Answer = { status: 'ok'; result: SpecResult } | Exclude<BlockAnswer, { status: 'ok' }>;

/** How a run's queries go: past the cache or not, and the time their relative dates resolve at. */
export interface RunHow {
    fresh: boolean;
    at: number;
}

export interface RunPorts {
    specs: Pick<DataSpecsShape, 'run'>;
}

/** Runs `work` over `items`, `PARALLEL` at a time, answers in order. */
async function pooled<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
    const out: R[] = [];
    let next = 0;
    const lane = async () => {
        while (next < items.length) {
            const i = next++;
            out[i] = await work(items[i]!);
        }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, lane));
    return out;
}

/** A bucket's place in a window, as a result's `period` numbers it: 1 for the window's first bucket. */
function placeIn(first: string, day: SpecCell, bucket: DateBucket): number | null {
    if (typeof day !== 'string') {
        return null;
    }
    try {
        const place = bucketsOf({ from: first, to: day }, bucket, day, 10_000).length;
        return place < 1 ? null : place;
    } catch {
        return null;
    }
}

/**
 * The window's answer and the comparison windows' as one result: the
 * window's columns, then the comparisons' (their figures, and with a
 * time bucket each bucket's `period` and its dates in each window).
 * Rows match by their groups and, with a time bucket, by the bucket's
 * place in its window; a row only one side has is kept with the other's
 * figures empty. `bucket`: the spec's time bucket.
 */
export function mergeResults(main: SpecResult, comparisons: SpecResult, bucket?: DateBucket): SpecResult {
    const theirNames = new Set(comparisons.columns.map((c) => c.name));
    const groups = main.columns
        .filter((c) => (c.role === 'group' || c.role === 'segment') && theirNames.has(c.name))
        .map((c) => c.name);
    const time = main.columns.find((c) => c.role === 'time')?.name;
    const byPeriod = !!bucket && !!time && comparisons.columns.some((c) => c.role === 'period');
    const firstDay = (rows: SpecRow[]) =>
        main.window?.from ??
        rows
            .map((r) => r.values[time!])
            .filter((v): v is string => typeof v === 'string')
            .sort()[0];
    const known = new Set(main.columns.map((c) => c.name));
    const added: SpecColumn[] = comparisons.columns.filter((c) => !known.has(c.name));

    const mergeRows = (mine: SpecRow[], others: SpecRow[]): SpecRow[] => {
        const first = byPeriod ? firstDay(mine) : undefined;
        const place = (row: SpecRow): SpecCell =>
            first === undefined ? null : placeIn(first, row.values[time!] ?? null, bucket!);
        const key = (row: SpecRow, period: SpecCell) =>
            JSON.stringify([...(byPeriod ? [period] : []), ...groups.map((name) => row.values[name] ?? null)]);
        const theirs = new Map<string, SpecRow>();
        for (const row of others) {
            theirs.set(key(row, row.values.period ?? null), row);
        }
        const out: SpecRow[] = mine.map((row) => {
            const period = byPeriod ? place(row) : null;
            const k = key(row, period);
            const other = theirs.get(k);
            theirs.delete(k);
            const values: Record<string, SpecCell> = { ...row.values };
            for (const c of added) {
                values[c.name] = c.role === 'period' ? period : (other?.values[c.name] ?? null);
            }
            return { ...row, values };
        });
        for (const other of theirs.values()) {
            const values: Record<string, SpecCell> = {};
            for (const c of [...main.columns, ...added]) {
                values[c.name] = other.values[c.name] ?? null;
            }
            out.push({ values, ...(other.partial ? { partial: other.partial } : {}) });
        }
        return out;
    };

    const totals =
        main.totals || comparisons.totals
            ? {
                  ...main.totals,
                  ...Object.fromEntries(
                      added
                          .filter((c) => c.role === 'measure')
                          .map((c) => [c.name, comparisons.totals?.[c.name] ?? null]),
                  ),
              }
            : null;
    const subtotals = main.subtotals
        ? Object.fromEntries(
              Object.entries(main.subtotals).map(([name, rows]) => [
                  name,
                  mergeRows(rows, comparisons.subtotals?.[name] ?? []),
              ]),
          )
        : undefined;
    const excluded =
        main.excluded || comparisons.excluded
            ? {
                  rows: main.excluded?.rows ?? 0,
                  value: {
                      ...main.excluded?.value,
                      ...Object.fromEntries(
                          added
                              .filter((c) => c.role === 'measure')
                              .map((c) => [c.name, comparisons.excluded?.value[c.name] ?? null]),
                      ),
                  },
              }
            : undefined;
    const from = [main.sourceRange.from, comparisons.sourceRange.from];
    const to = [main.sourceRange.to, comparisons.sourceRange.to];
    const users = { ...main.users, ...comparisons.users };
    return {
        ...main,
        columns: [...main.columns, ...added],
        rows: mergeRows(main.rows, comparisons.rows),
        totals,
        ...(subtotals ? { subtotals } : {}),
        ...(excluded ? { excluded } : {}),
        truncated: main.truncated || comparisons.truncated,
        ...(comparisons.windows ? { windows: comparisons.windows } : {}),
        // The dates read for either: open where either is.
        sourceRange: {
            from: from.includes(null) ? null : [...from].sort()[0]!,
            to: to.includes(null) ? null : [...to].sort().at(-1)!,
        },
        ...(Object.keys(users).length ? { users } : {}),
        at: Math.min(main.at, comparisons.at),
        cached: main.cached && comparisons.cached,
    };
}

/** A group's value that narrows a query to a row: its field, and the value exactly. */
export interface RowGroup {
    field: string;
    value: string | number | boolean | null;
}

/**
 * The groups that narrow a query to a row: each group's field and its
 * value, compared exactly as the grouping computed it. Null when a
 * column that places the row reads no one field's value (a time bucket,
 * a segment, a period, a field grouped in buckets, `bucketed`): such a
 * row has no detail.
 */
export function rowConditions(
    parent: Pick<SpecResult, 'columns'>,
    row: SpecRow,
    bucketed: ReadonlySet<string> = new Set(),
): RowGroup[] | null {
    const groups: RowGroup[] = [];
    for (const column of parent.columns) {
        if (column.role === 'measure') {
            continue;
        }
        if (column.role !== 'group' || !column.field || bucketed.has(column.field)) {
            return null;
        }
        groups.push({ field: column.field, value: row.values[column.name] ?? null });
    }
    return groups.length ? groups : null;
}

/** What a set of blocks needs: those blocks, the blocks they read figures or queries from, and the checks they show. */
export function needed(def: ReadDefinition, names: readonly string[]): { blocks: Set<string>; checks: Set<string> } {
    const blocks = new Set<string>();
    const checks = new Set<string>();
    const visit = (name: string) => {
        if (blocks.has(name) || !Object.hasOwn(def.blocks, name)) {
            return;
        }
        blocks.add(name);
        const refs: string[] = [];
        const walk = (node: unknown, key?: string) => {
            if (Array.isArray(node)) {
                if (key === 'checks' || key === 'gaps' || key === 'unverifiedWhen') {
                    node.forEach((c) => typeof c === 'string' && checks.add(c));
                    return;
                }
                node.forEach((item) => walk(item));
            } else if (node && typeof node === 'object') {
                for (const [k, v] of Object.entries(node)) {
                    if (k === 'check' && typeof v === 'string') {
                        checks.add(v);
                    } else if (k === 'block' && typeof v === 'string') {
                        refs.push(v);
                    } else if (k === 'measure' && typeof v === 'string' && v.includes('.')) {
                        refs.push(v.slice(0, v.indexOf('.')));
                    } else if (k === 'markdown' && typeof v === 'string') {
                        for (const ref of bindingRefs(v)) {
                            const [kind, first] = ref.split('.');
                            if (kind === 'tile' && first) {
                                refs.push(first);
                            } else if (kind === 'check' && first) {
                                checks.add(first);
                            }
                        }
                    } else {
                        walk(v, k);
                    }
                }
            }
        };
        walk(def.blocks[name]);
        refs.forEach(visit);
    };
    names.forEach(visit);
    return { blocks, checks };
}

export class DashboardRuns {
    constructor(private ports: RunPorts) {}

    /**
     * One query as the viewer: each spec it runs as (`runSpecs`), merged.
     * `source` is the definition's name for the query's source.
     */
    async query(
        who: string | DataReader,
        def: ReadDefinition,
        query: SourceQuery,
        values: ParamValues,
        ctx: ResolveContext,
        how: RunHow,
        scope: {
            /** Only the rows of one group: a table row's detail. */
            exact?: RowGroup[];
            /** One figure over the whole window: a check's side, whatever bucket it names. */
            whole?: boolean;
        } = {},
    ): Promise<Answer> {
        const source = Object.hasOwn(def.sources, query.source) ? def.sources[query.source] : undefined;
        if (!source || typeof source !== 'object' || !('dataset' in source)) {
            return {
                status: 'error',
                code: DASHBOARD_RUN_CODES.sourceUnavailable,
                message: 'Plugin data sources aren’t available yet.',
            };
        }
        const resolved = resolveBlockQuery(def as DashboardDefinition, query, values, ctx);
        if (!resolved.ok) {
            return { status: 'error', code: DASHBOARD_RUN_CODES.specProblems, message: resolved.problems[0]?.message };
        }
        const spec = scope.whole ? wholeWindow(resolved.spec) : resolved.spec;
        const results: SpecResult[] = [];
        for (const one of runSpecs(spec)) {
            try {
                const answer = await this.ports.specs.run(
                    who,
                    { spec: one, fresh: how.fresh },
                    'dashboard',
                    how.at,
                    scope.exact,
                );
                if ('ok' in answer) {
                    return {
                        status: 'error',
                        code: DASHBOARD_RUN_CODES.specProblems,
                        message: answer.problems[0]?.message,
                    };
                }
                results.push(answer);
            } catch (error) {
                if (error instanceof DataError && (error.status === 404 || error.status === 403)) {
                    return { status: 'no_access', source: query.source };
                }
                if (error instanceof DataError) {
                    const code = blockErrorCode(error.code);
                    // A code the list doesn't have may carry the engine's own text (paths, SQL): never shown.
                    return code === DASHBOARD_RUN_CODES.queryFailed
                        ? { status: 'error', code }
                        : { status: 'error', code, message: error.message };
                }
                return { status: 'error', code: DASHBOARD_RUN_CODES.queryFailed };
            }
        }
        const [first, second] = results;
        return { status: 'ok', result: second ? mergeResults(first!, second, spec.time?.bucket) : first! };
    }

    /**
     * The blocks' answers and the checks' results. `only`: these blocks
     * and what they need (`needed`); everything when absent. A block that
     * shares another's query (`{ block }`) gets the same answer, run once.
     */
    async run(
        who: string | DataReader,
        def: ReadDefinition,
        values: ParamValues,
        ctx: ResolveContext,
        options: RunHow & { only?: readonly string[] },
    ): Promise<{ blocks: Record<string, BlockAnswer>; checks: DashboardCheckResult[] }> {
        const want = options.only
            ? needed(def, options.only)
            : { blocks: new Set(Object.keys(def.blocks)), checks: new Set((def.checks ?? []).map((c) => c.name)) };
        const runs = new Map<string, { query: SourceQuery; for: string[] }>();
        for (const name of want.blocks) {
            const source = blockSource(def as DashboardDefinition, name);
            if (source) {
                const entry = runs.get(source.block) ?? { query: source.query, for: [] };
                entry.for.push(name);
                runs.set(source.block, entry);
            }
        }
        const checks = (def.checks ?? []).filter((c) => want.checks.has(c.name));
        const sides = checks.flatMap((check) =>
            ('compare' in check ? (['left', 'right'] as const) : (['count'] as const)).map((side) => ({ check, side })),
        );
        const jobs = [
            ...[...runs.values()].map((r) => () => this.query(who, def, r.query, values, ctx, options)),
            ...sides.map(
                ({ check, side }) =>
                    () =>
                        this.query(who, def, checkQuery(check, side), values, ctx, options, { whole: true }),
            ),
        ];
        const answers = await pooled(jobs, (job) => job());

        const blocks: Record<string, BlockAnswer> = {};
        [...runs.values()].forEach((r, i) => {
            for (const name of r.for) {
                blocks[name] = answers[i]!;
            }
        });
        const sideAnswers = answers.slice(runs.size);
        const results = checks.map((check) => {
            const mine = sides.flatMap((s, i) =>
                s.check === check ? [{ side: s.side, answer: sideAnswers[i]! }] : [],
            );
            return this.checkResult(check, mine, options.at);
        });
        return { blocks, checks: results };
    }

    private checkResult(
        check: DashboardCheck,
        sides: Array<{ side: 'left' | 'right' | 'count'; answer: Answer }>,
        at: number,
    ): DashboardCheckResult {
        const figures: CheckFigures = {};
        let reason: string | undefined;
        let reasonCode: DashboardCheckResult['reasonCode'];
        let reasonParams: DashboardCheckResult['reasonParams'];
        let format: ReturnType<typeof columnOf> | undefined;
        const figure = (result: SpecResult, name: string): number | null => {
            const value = result.rows[0]?.values[name] ?? result.totals?.[name] ?? null;
            return typeof value === 'number' ? value : null;
        };
        for (const { side, answer } of sides) {
            if (answer.status !== 'ok') {
                if (reason === undefined) {
                    if (answer.status === 'no_access') {
                        reason = `You can’t read the source "${answer.source}".`;
                        reasonCode = 'no_access';
                        reasonParams = { source: answer.source };
                    } else if (answer.code === DASHBOARD_RUN_CODES.sourceUnavailable) {
                        reason = 'Plugin data sources aren’t available yet.';
                        reasonCode = 'source_unavailable';
                    } else {
                        reason = 'Its query didn’t run.';
                        reasonCode = 'query_failed';
                    }
                }
                figures[side === 'count' ? 'unmatched' : side] = null;
                continue;
            }
            if (side === 'count') {
                figures.rows = figure(answer.result, 'rows');
                figures.unmatched = figure(answer.result, 'unmatched');
            } else {
                figures[side] = figure(answer.result, 'value');
                format ??= columnOf(answer.result, 'value');
            }
        }
        return evaluateCheck(check, figures, at, {
            ...(reason ? { reason } : {}),
            ...(reasonCode ? { reasonCode } : {}),
            ...(reasonParams ? { reasonParams } : {}),
            ...(format ? { format } : {}),
        });
    }

    /**
     * A table row's detail: the block's own query (to find the row by its
     * key, `tableRowKey`), then its detail query narrowed to the row's
     * groups. `row_not_found` when no row of the block has that key,
     * `no_detail` when the row has no one field per group to narrow by.
     */
    async detail(
        who: string | DataReader,
        def: ReadDefinition,
        block: { name: string; query: SourceQuery; detail: SourceQuery; label: string },
        row: string,
        values: ParamValues,
        ctx: ResolveContext,
        how: RunHow,
    ): Promise<BlockAnswer | 'row_not_found' | 'no_detail'> {
        const parent = await this.query(who, def, block.query, values, ctx, how);
        if (parent.status !== 'ok') {
            return parent;
        }
        const found = parent.result.rows.find((r) => tableRowKey(parent.result, r, block.label) === row);
        if (!found) {
            return 'row_not_found';
        }
        // The fields the block groups in buckets (a date's month, a number's steps): no one value to narrow by.
        const resolved = resolveBlockQuery(def as DashboardDefinition, block.query, values, ctx);
        const bucketed = new Set(
            (resolved.ok ? (resolved.spec.groupBy ?? []) : []).flatMap((g) =>
                'field' in g && g.bucket !== undefined ? [g.field] : [],
            ),
        );
        const conditions = rowConditions(parent.result, found, bucketed);
        if (!conditions) {
            return 'no_detail';
        }
        // A day group is a day in the table's zone: a detail reading days in another can't be narrowed to it.
        const detail = resolveBlockQuery(def as DashboardDefinition, block.detail, values, ctx);
        const zone = detail.ok ? (detail.spec.timeZone && ianaTimeZone(detail.spec.timeZone)) || 'UTC' : undefined;
        const days = parent.result.columns.some((c) => c.role === 'group' && c.kind === 'date');
        if (days && zone !== undefined && zone !== parent.result.timeZone) {
            return 'no_detail';
        }
        return this.query(who, def, block.detail, values, ctx, how, { exact: conditions });
    }
}
