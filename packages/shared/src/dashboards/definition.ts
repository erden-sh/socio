/**
 * A dashboard's definition (CB-452): its sources, parameters, layout,
 * blocks and checks, as versioned JSON. The server, the web client,
 * Socio Mobile, the agent tools and `@socio/plugin-ui` share this one
 * schema. A definition never holds rows or SQL: each block's query is a
 * query spec (`../dataset-query/spec.ts`) that names one of the
 * dashboard's sources and may leave typed slots for the viewer's
 * parameters (`./resolve.ts`).
 *
 * Two schemas, for the two directions, as views have:
 *
 * - `dashboardDefinition` is what a save must be: strict, every enum
 *   closed. `checkDashboardDefinition` adds the rules between parts and
 *   checks each block's query, for every value its switches can take, as
 *   a query spec, listing every problem at once with its JSON path. The
 *   server then checks the specs against the sources' live fields.
 * - `readDashboardDefinition` is what a client reads: a block of a type
 *   this client doesn't know, or one a newer schema shaped differently,
 *   is kept as `unsupported` with its title, never dropped.
 */
import { z } from 'zod';

import {
    coded,
    DATE_BUCKETS,
    filterNode,
    ISO_DATE,
    isCalendarDate,
    NAMED_WINDOWS,
    SAVED_WINDOWS,
    queryWindow,
    RELATIVE_UNITS,
    SPEC_NAME,
    specPath,
    type SpecProblem,
    zodProblems,
} from '../dataset-query/spec.js';
import { listFormat } from '../locale.js';
import { ianaTimeZone } from '../time-zone.js';

import {
    blockQueryProblems,
    blockSource,
    checkQuery,
    checkSideNames,
    sharedBlock,
    uniqueProblems,
    type SourceQuery,
} from './resolve.js';
import { AUTO_STEP, isAutoStep } from './steps.js';

/**
 * The definition's schema version. Additive changes (a new optional
 * field, block type or parameter kind) keep the number; clients meet
 * them as unknowns (`readDashboardDefinition`). A removed field or a
 * changed meaning bumps it.
 */
export const DASHBOARDS_SCHEMA = 1;

/**
 * Where the workspace serves this schema version's JSON Schema (generated
 * from `dashboardDefinition`, `dashboardDefinitionJsonSchema`), as a path
 * on its own origin, so an editor or another tool gets it from the workspace,
 * never an outside host. A definition sent may name it in `$schema`; none is
 * stored or answered with one (`withoutSchemaRef`). A schema version bump is a
 * new address; the old one stays served.
 */
export const DASHBOARD_SCHEMA_PATH = `/api/dashboards/schema/${DASHBOARDS_SCHEMA}.json`;

/** The longest `$schema`, in characters. */
const SCHEMA_REF_MAX = 2_048;

/** `$schema` as a definition may declare it: the schema's path, or that path on any origin (a tool may expand it). */
const schemaRef = z
    .string()
    .max(SCHEMA_REF_MAX)
    .refine((ref) => {
        if (ref === DASHBOARD_SCHEMA_PATH) {
            return true;
        }
        try {
            const url = new URL(ref);
            return (
                (url.protocol === 'https:' || url.protocol === 'http:') &&
                url.pathname === DASHBOARD_SCHEMA_PATH &&
                !url.search &&
                !url.hash &&
                !url.username &&
                !url.password
            );
        } catch {
            return false;
        }
    }, `Use "${DASHBOARD_SCHEMA_PATH}" for this schema version.`);

/** The bounds of one definition. */
export const DASHBOARD_LIMITS = {
    blocks: 40,
    sources: 10,
    parameters: 10,
    checks: 40,
    /** The definition as JSON, in bytes. */
    bytes: 256 * 1024,
    title: 160,
    description: 1_000,
    markdown: 20_000,
    rows: 40,
    blocksPerRow: 4,
    tiles: 8,
    series: 6,
    tableColumns: 20,
    choices: 8,
    /** A block query's switch combinations checked at save. */
    switchCombinations: 64,
    /** The different specs one save or check runs against the live tables, all queries and switch values together. */
    liveChecks: 200,
    /** Dashboard checks (`POST /dashboards/validate`) a person may ask a minute. */
    validationsPerMinute: 30,
} as const;

/** A name in a definition (a block, source, parameter or check): letters, digits and `_`. */
export const dashboardName = z
    .string()
    .regex(SPEC_NAME, 'Use letters, digits and _ (up to 63, starting with a letter or _).')
    // A name a plain object already answers (`__proto__`, `constructor`, `toString`) would be
    // dropped or misread by the records that carry values by name, from request bodies on.
    .refine((name) => !(name in Object.prototype), 'This name is reserved: choose another.');
const title = z.string().trim().min(1).max(DASHBOARD_LIMITS.title);
const description = z.string().max(DASHBOARD_LIMITS.description);
const markdown = z.string().max(DASHBOARD_LIMITS.markdown);
/** A result column a block reads: a measure, a grouping, `<measure>:<window>`. */
const column = z.string().min(1).max(128);
const isoDate = z.string().regex(ISO_DATE).refine(isCalendarDate, 'Use a real date, YYYY-MM-DD.');

// Sources ---------------------------------------------------------------------

/** A dataset table, or a plugin's declared source; blocks name it by its key. */
export const dashboardSource = z.union([
    z
        .object({
            dataset: z.string().min(1).max(64),
            table: z.string().min(1).max(128),
            verified: filterNode.optional(),
        })
        .strict(),
    z
        .object({
            plugin: z.string().min(1).max(64),
            source: z.string().min(1).max(128),
            verified: filterNode.optional(),
        })
        .strict(),
]);
export type DashboardSource = z.infer<typeof dashboardSource>;

// Parameters ------------------------------------------------------------------

/** A choice's value: what a switch maps and a filter compares. */
export const choiceValue = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Use letters, digits, _ and - (up to 64).');
export const dateRange = z.tuple([isoDate, isoDate]);
export type DateRangeValue = z.infer<typeof dateRange>;

const paramBase = {
    name: dashboardName,
    label: title,
    /** Kept for the person on any device (`person`, the default), or in the link only (`url`). */
    remember: z.enum(['person', 'url']).optional(),
};
export const choiceParam = z
    .object({
        ...paramBase,
        kind: z.literal('choice'),
        choices: z
            .array(z.object({ value: choiceValue, label: title, help: description.optional() }).strict())
            .min(2)
            .max(DASHBOARD_LIMITS.choices),
        default: choiceValue,
    })
    .strict();
export const windowParam = z
    .object({
        ...paramBase,
        kind: z.literal('window'),
        default: queryWindow,
        /** The windows offered, as a switch; any window when absent. */
        choices: z.array(z.enum(NAMED_WINDOWS)).min(2).max(DASHBOARD_LIMITS.choices).optional(),
    })
    .strict();
export const dateRangeParam = z.object({ ...paramBase, kind: z.literal('date_range'), default: dateRange }).strict();
export const dashboardParam = z.discriminatedUnion('kind', [choiceParam, windowParam, dateRangeParam]);
export type DashboardParam = z.infer<typeof dashboardParam>;

// Conditions ------------------------------------------------------------------

const comparison = {
    lt: z.number().optional(),
    lte: z.number().optional(),
    gt: z.number().optional(),
    gte: z.number().optional(),
    eq: z.number().optional(),
};
const conditionLeaf = z.union([
    z.object({ check: dashboardName, is: z.enum(['pass', 'fail', 'unknown']) }).strict(),
    /** A figure, `<block>.<column>` (`kpis.net`), against numbers. */
    z
        .object({ measure: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}\.[^.\s]{1,128}$/), ...comparison })
        .strict()
        .refine((c) => ['lt', 'lte', 'gt', 'gte', 'eq'].some((k) => k in c), 'Compare with lt, lte, gt, gte or eq.'),
]);
/** When a callout shows or a tile warns: one condition, or all or any of several. */
export const blockCondition = z.union([
    conditionLeaf,
    z.object({ all: z.array(conditionLeaf).min(1).max(10) }).strict(),
    z.object({ any: z.array(conditionLeaf).min(1).max(10) }).strict(),
]);
export type BlockCondition = z.infer<typeof blockCondition>;

// Blocks ----------------------------------------------------------------------

/**
 * A block's query: a query spec whose `source` is one of the
 * dashboard's sources by name, with parameter slots (`./resolve.ts`);
 * or `{ block }`, another block's query, run once for both.
 */
export const blockQuery = z.union([
    z.object({ block: dashboardName }).strict(),
    z.object({ source: dashboardName }).catchall(z.unknown()),
]);
export type BlockQuery = z.infer<typeof blockQuery>;

const blockBase = {
    title,
    description: description.optional(),
    /** Checks that, when not passing, mark the block's figures unverified. */
    unverifiedWhen: z.array(dashboardName).min(1).max(10).optional(),
};
const series = z.object({ column, label: title }).strict();
const better = z.enum(['up', 'down', 'none']);
const tableColumn = z
    .object({
        column,
        label: title,
        show: z.enum(['value', 'change', 'share']).optional(),
        comparison: column.optional(),
        better: better.optional(),
    })
    .strict();

export const tilesBlock = z
    .object({
        ...blockBase,
        type: z.literal('tiles'),
        query: blockQuery,
        tiles: z
            .array(
                z
                    .object({
                        measure: column,
                        label: title,
                        comparison: column.optional(),
                        comparisonLabel: title.optional(),
                        showPrevious: z.boolean().optional(),
                        better: better.optional(),
                        highlight: z.boolean().optional(),
                        /** A sparkline from another block's result. */
                        spark: z.object({ block: dashboardName, measure: column }).strict().optional(),
                        warnWhen: blockCondition.optional(),
                    })
                    .strict(),
            )
            .min(1)
            .max(DASHBOARD_LIMITS.tiles),
    })
    .strict();

const chartFields = {
    ...blockBase,
    query: blockQuery,
    /**
     * The x axis: a grouping's column, or the time bucket's. Without it, the
     * answer's time column, which is named after the time field the query
     * reads (and so changes with a `$switch` on it); the query must then have
     * a time bucket.
     */
    x: column.optional(),
    xLabel: title,
    bucket: z.enum(DATE_BUCKETS).optional(),
    series: z.array(series).min(1).max(DASHBOARD_LIMITS.series),
    comparison: series.optional(),
    /** The table block that shows the same figures, for `aria-describedby`. */
    table: dashboardName.optional(),
};
export const barBlock = z.object({ ...chartFields, type: z.literal('bar'), stacked: z.boolean().optional() }).strict();
export const lineBlock = z.object({ ...chartFields, type: z.literal('line') }).strict();

export const tableBlock = z
    .object({
        ...blockBase,
        type: z.literal('table'),
        query: blockQuery,
        label: z.object({ column, label: title, bucket: z.enum(DATE_BUCKETS).optional() }).strict(),
        columns: z.array(tableColumn).min(1).max(DASHBOARD_LIMITS.tableColumns),
        /** A row's nested table, loaded when opened: this query narrowed to the row's groups. */
        detail: z
            .object({ query: z.object({ source: dashboardName }).catchall(z.unknown()), label: tableColumn.optional() })
            .strict()
            .optional(),
        /** Show the unverified figures left out of the total, as their own row. */
        showExcluded: z.boolean().optional(),
    })
    .strict();

export const checksBlock = z
    .object({
        ...blockBase,
        type: z.literal('checks'),
        checks: z.array(dashboardName).min(1).max(DASHBOARD_LIMITS.checks),
        /** Informational checks listed under "Known gaps". */
        gaps: z.array(dashboardName).max(DASHBOARD_LIMITS.checks).optional(),
    })
    .strict();
export const statusBlock = z
    .object({
        ...blockBase,
        type: z.literal('status'),
        checks: z.array(dashboardName).min(1).max(DASHBOARD_LIMITS.checks),
    })
    .strict();
export const textBlock = z.object({ ...blockBase, type: z.literal('text'), markdown }).strict();
export const calloutBlock = z
    .object({
        ...blockBase,
        type: z.literal('callout'),
        tone: z.enum(['info', 'warning', 'success']),
        lead: title,
        markdown: markdown.optional(),
        visibleWhen: blockCondition.optional(),
    })
    .strict();
export const notesBlock = z.object({ ...blockBase, type: z.literal('notes'), markdown }).strict();

export const dashboardBlock = z.discriminatedUnion('type', [
    tilesBlock,
    barBlock,
    lineBlock,
    tableBlock,
    checksBlock,
    statusBlock,
    textBlock,
    calloutBlock,
    notesBlock,
]);
export type DashboardBlock = z.infer<typeof dashboardBlock>;
export type DashboardBlockType = DashboardBlock['type'];
export const DASHBOARD_BLOCK_TYPES = dashboardBlock.options.map((o) => o.shape.type.value);

// Checks ----------------------------------------------------------------------

/** One side of a comparison: an aggregate of one source. */
export const checkSide = z
    .object({
        source: dashboardName,
        measure: z
            .object({
                op: z.enum(['count', 'count_distinct', 'sum', 'avg', 'min', 'max']),
                field: z.unknown().optional(),
                where: z.unknown().optional(),
            })
            .strict(),
        filter: z.unknown().optional(),
        time: z.unknown().optional(),
        window: z.unknown().optional(),
    })
    .strict();
export type CheckSide = z.infer<typeof checkSide>;

const checkBase = {
    name: dashboardName,
    label: title,
    /** `info`: listed under known gaps, never failing the status. */
    severity: z.literal('info').optional(),
    /**
     * What a check that isn't passing does, besides marking the blocks that
     * name it: `block` stops publishing, and saves of a published dashboard,
     * until it passes; `mark` (the default) stops nothing.
     */
    onFail: z.enum(['block', 'mark']).optional(),
};
export const compareCheck = z
    .object({
        ...checkBase,
        compare: z
            .object({
                left: checkSide,
                right: checkSide,
                tolerance: z
                    .object({
                        abs: z.number().nonnegative().optional(),
                        rel: z.number().nonnegative().max(1).optional(),
                    })
                    .strict()
                    .optional(),
            })
            .strict(),
    })
    .strict();
export const countCheck = z
    .object({
        ...checkBase,
        count: z
            .object({
                source: dashboardName,
                where: z.unknown(),
                filter: z.unknown().optional(),
                time: z.unknown().optional(),
                window: z.unknown().optional(),
                expect: z.union([
                    z.enum(['zero', 'nonzero']),
                    z.object({ lte: z.number().int().nonnegative() }).strict(),
                ]),
            })
            .strict(),
    })
    .strict();
/**
 * How much of something matches `where` (what is missing or unclassified),
 * as a share of the rows or of a field's sum, and the most allowed.
 */
export const shareCheck = z
    .object({
        ...checkBase,
        share: z
            .object({
                source: dashboardName,
                where: z.unknown(),
                of: z.discriminatedUnion('op', [
                    z.object({ op: z.literal('count') }).strict(),
                    z
                        .object({
                            op: z.literal('sum'),
                            field: z.unknown(),
                        })
                        .strict(),
                ]),
                max: z
                    .number()
                    .min(0)
                    .lt(1, 'Write the limit as a fraction below 1: 0.02 is 2%.')
                    // So a limit always shows exactly (`formatLimit`), and a share beside it reads true.
                    .refine((max) => Number(max.toFixed(10)) === max, 'Use at most 10 digits after the point.'),
                filter: z.unknown().optional(),
                time: z.unknown().optional(),
                window: z.unknown().optional(),
            })
            .strict(),
    })
    .strict();
/** Whether the newest value of a date field, up to today, is recent enough. */
export const freshCheck = z
    .object({
        ...checkBase,
        fresh: z
            .object({
                source: dashboardName,
                field: z.unknown(),
                within: z.object({ count: z.number().int().min(1).max(366), unit: z.enum(RELATIVE_UNITS) }).strict(),
                filter: z.unknown().optional(),
            })
            .strict(),
    })
    .strict();
export const dashboardCheck = z.union([compareCheck, countCheck, shareCheck, freshCheck]);
export type DashboardCheck = z.infer<typeof dashboardCheck>;

/** The checks that must pass before a definition goes live. */
export const blockingChecks = (def: Pick<DashboardDefinition, 'checks'>) =>
    (def.checks ?? []).filter((check) => check.onFail === 'block');

/**
 * A check as clients from before `onFail`, `share` and `fresh` read it: they parse
 * checks strictly and drop one they don't know. `onFail` is left out, and a
 * `share` or `fresh` becomes a whole `count` check with its name and label. No client
 * works out a check: the run answers its result, so the stand-in's `expect`
 * is only what the shape needs.
 */
function readerCheck(check: unknown): unknown {
    if (!check || typeof check !== 'object') {
        return check;
    }
    const { onFail, share, fresh, ...rest } = check as Record<string, unknown>;
    if (share) {
        const { of: _of, max: _max, ...count } = share as Record<string, unknown>;
        return { ...rest, count: { ...count, expect: { lte: 0 } } };
    }
    if (fresh) {
        const { field, within: _within, ...count } = fresh as Record<string, unknown>;
        return { ...rest, count: { ...count, where: { field, op: 'is_not_empty' }, expect: 'zero' } };
    }
    return onFail === undefined ? check : rest;
}

/**
 * A stored definition as a reader gets it, with every check in a form older
 * clients keep (`readerCheck`). Nothing a reader draws depends on what is
 * left out: a check's result carries its own figures. The same object when
 * every check is already in that form.
 */
export function readerForm(definition: unknown): unknown {
    const checks = (definition as { checks?: unknown } | null | undefined)?.checks;
    if (!Array.isArray(checks)) {
        return definition;
    }
    const read = checks.map(readerCheck);
    return read.every((check, i) => check === checks[i]) ? definition : { ...(definition as object), checks: read };
}

// The definition --------------------------------------------------------------

export const dashboardLayout = z
    .object({
        rows: z
            .array(
                z
                    .object({
                        blocks: z.array(dashboardName).min(1).max(DASHBOARD_LIMITS.blocksPerRow),
                        /** Relative widths, one per block; equal when absent. */
                        widths: z.array(z.number().int().min(1).max(12)).optional(),
                    })
                    .strict(),
            )
            .min(1)
            .max(DASHBOARD_LIMITS.rows),
    })
    .strict();

export const dashboardDefinition = z
    .object({
        /** The JSON Schema a tool resolves: taken, never kept (`withoutSchemaRef`). */
        $schema: schemaRef.optional(),
        schema: z.literal(DASHBOARDS_SCHEMA),
        title,
        description: description.optional(),
        /** The workspace's zone (the default, decision 13), or an IANA zone of the dashboard's own. */
        timeZone: z
            .string()
            .refine(
                (zone) => zone === 'workspace' || ianaTimeZone(zone) !== undefined,
                'Use "workspace" or an IANA zone.',
            )
            .optional(),
        sources: z.record(dashboardName, dashboardSource),
        parameters: z.array(dashboardParam).max(DASHBOARD_LIMITS.parameters).optional(),
        layout: dashboardLayout,
        blocks: z.record(dashboardName, dashboardBlock),
        checks: z.array(dashboardCheck).max(DASHBOARD_LIMITS.checks).optional(),
    })
    .strict();
/** A definition as it is stored and answered. */
export type DashboardDefinition = Omit<z.infer<typeof dashboardDefinition>, '$schema'>;

/**
 * What an editor says about a field: the definition's own fields, and
 * those further in, by name. They go into the JSON Schema only, not on the
 * zod schemas, which every page's bundle holds.
 */
const FIELD_HELP: Record<string, string> = {
    schema: 'The version of this format.',
    title: 'The dashboard’s name, in the list and at the top of its page.',
    description: 'A line under the title.',
    timeZone: 'The time zone days and months are counted in: "workspace" (the default) or an IANA zone.',
    sources: 'The dataset tables and plugin sources the blocks read, each by a name of your own.',
    parameters: 'The settings above the blocks that a reader can change.',
    layout: 'The rows of the page, and the blocks in each by name.',
    blocks: 'What the dashboard shows, each block by a name the layout uses.',
    checks: 'Comparisons that say whether the figures can be trusted.',
};
const INNER_FIELD_HELP: Record<string, string> = {
    verified: 'Which rows count as verified.',
    remember: 'Where the reader’s choice is kept: for the person on any device (the default), or in the link only.',
    widths: 'Relative widths, one per block; equal without it.',
    query: 'The figures to read: a query on one of the sources, or { "block": … } to share another block’s.',
    unverifiedWhen: 'Checks that, when not passing, mark the block’s figures unverified.',
    better: 'Which direction of change is good. Without it, what the metric says, or none if it doesn’t say; of a figure without a metric, up.',
    x: 'The column along the x axis. Without it, the query’s time column.',
    warnWhen: 'When the tile shows a warning.',
    visibleWhen: 'When the callout shows; always, without it.',
    showExcluded: 'Show the unverified figures left out of the total, as their own row.',
    share: 'How much of the data has a problem, as a share, and the most allowed.',
    fresh: 'Whether the newest value of a date field is recent enough.',
    severity: '"info" lists the check under known gaps; it never fails the status.',
    onFail: '"block" stops publishing, and saves of a published dashboard, until the check passes; "mark" (the default) stops nothing.',
};
/** The fields of a check's own kind, whose names mean something else further out. */
const CHECK_FIELD_HELP: Record<string, Record<string, string>> = {
    share: {
        source: 'The source to read, by its name in "sources".',
        where: 'The condition of the rows that count against the limit, such as an empty region.',
        of: 'What the share is of: the rows, or the sum of a field.',
        field: 'A number field whose amounts are all positive or all negative.',
        max: 'The largest share that passes, as a fraction below 1, with at most 10 digits after the point: 0.02 is 2%.',
        filter: 'The rows to look at; all without it.',
        time: 'The date field the window reads.',
        window: 'The dates to look at; all without it.',
    },
    fresh: {
        source: 'The source to read, by its name in "sources".',
        field: 'A date, or date and time, field. Dates after today are ignored.',
        within: 'How old the newest value may be. For a date, 1 day accepts today and yesterday; for a date and time, the same time yesterday or later.',
        filter: 'The rows to look at; all without it.',
    },
};
/** Adds each field's words to every `properties` in the schema. `inner`: the words of the fields further in. */
function describeFields(node: unknown, help: Record<string, string>, inner: Record<string, string>): void {
    if (!node || typeof node !== 'object') {
        return;
    }
    for (const [key, value] of Object.entries(node)) {
        if (key === 'properties') {
            for (const [name, field] of Object.entries(value as Record<string, Record<string, unknown>>)) {
                if (help[name]) {
                    field.description = help[name];
                }
                const words = Object.hasOwn(CHECK_FIELD_HELP, name) ? { ...inner, ...CHECK_FIELD_HELP[name] } : inner;
                describeFields(field, words, words);
            }
        } else {
            describeFields(value, inner, inner);
        }
    }
}

/**
 * The JSON Schema (draft 2020-12) of what a save accepts, generated from
 * `dashboardDefinition` so it can't drift. It carries the shape, the
 * limits and the closed enums; the rules between parts and the live
 * fields are the server's (`checkDashboardDefinition`). Of another `definition`
 * that extends it, with the words of the fields it adds.
 */
export function dashboardDefinitionJsonSchema(
    definition: z.ZodType = dashboardDefinition,
    help: Record<string, string> = {},
): Record<string, unknown> {
    const json = z.toJSONSchema(definition, {
        unrepresentable: 'any',
        io: 'input',
        // What a save accepts (`notSavedYet`), which is less than what is read.
        override: ({ jsonSchema }) => {
            if (jsonSchema.enum && NAMED_WINDOWS.every((name) => jsonSchema.enum!.includes(name))) {
                jsonSchema.enum = [...SAVED_WINDOWS];
            } else if (jsonSchema.enum?.includes(AUTO_STEP)) {
                jsonSchema.enum = [...DATE_BUCKETS];
            }
            if (jsonSchema.properties?.limit && (jsonSchema.properties.metric || jsonSchema.properties.metrics)) {
                delete jsonSchema.properties.limit;
            }
        },
    }) as {
        properties: Record<string, unknown>;
    };
    describeFields(json, { ...help, ...FIELD_HELP }, { ...help, ...INNER_FIELD_HELP });
    json.properties.$schema = {
        type: 'string',
        description: 'Where this schema is served. Optional: a saved dashboard leaves it out.',
        examples: [DASHBOARD_SCHEMA_PATH],
    };
    return {
        ...json,
        $id: DASHBOARD_SCHEMA_PATH,
        title: `Socio dashboard definition, schema ${DASHBOARDS_SCHEMA}`,
    };
}

/**
 * A definition without its `$schema`, as it is stored and answered. v0.78.0 refuses the key, so a
 * dashboard stored with it couldn't be saved or published after a rollback, or by the older server
 * during a deploy. It can be stored once every release we can go back to accepts it (from the one
 * after v0.78.0).
 */
export function withoutSchemaRef<T>(definition: T): T {
    if (!definition || typeof definition !== 'object' || !Object.hasOwn(definition, '$schema')) {
        return definition;
    }
    const { $schema: _dropped, ...rest } = definition as T & { $schema: unknown };
    return rest as T;
}

export type DefinitionCheck =
    | { ok: true; definition: DashboardDefinition; problems: [] }
    | { ok: false; problems: SpecProblem[] };

/**
 * A definition's size as the limit counts it: without its `$schema`, which
 * isn't stored and has a limit of its own.
 */
function definitionBytes(input: unknown): number {
    return utf8Length(JSON.stringify(withoutSchemaRef(input) ?? null));
}

/** The most bytes a definition sent takes: the limit, with room for the longest `$schema` and its key. */
export const SENT_DEFINITION_BYTES = DASHBOARD_LIMITS.bytes + 4 * SCHEMA_REF_MAX + 64;

/** Why `input` can't be read as a definition at all: JSON no definition has (`hostileJson`), or too much of it. */
export function unreadableDefinition(input: unknown): SpecProblem | null {
    const hostile = hostileJson(input);
    if (hostile) {
        return hostile;
    }
    return definitionBytes(input) > DASHBOARD_LIMITS.bytes
        ? coded('$', 'dashboard_too_large', 'Keep a dashboard under 256 KB.', { kb: DASHBOARD_LIMITS.bytes / 1024 })
        : null;
}

/** Whether `input` is a definition a save accepts, with every problem at once. */
export function checkDashboardDefinition(input: unknown): DefinitionCheck {
    const unreadable = unreadableDefinition(input);
    if (unreadable) {
        return { ok: false, problems: [unreadable] };
    }
    return checkFilledInDefinition(input);
}

/** The same of a definition whose metrics the server filled in: what they add to its size is no matter of its author's. */
export function checkFilledInDefinition(input: unknown): DefinitionCheck {
    const parsed = dashboardDefinition.safeParse(input);
    if (!parsed.success) {
        return {
            ok: false,
            problems: zodProblems(parsed.error, input),
        };
    }
    const problems = definitionProblems(parsed.data);
    return problems.length
        ? { ok: false, problems }
        : { ok: true, definition: withoutSchemaRef(parsed.data), problems: [] };
}

const NOT_SAVED: readonly unknown[] = NAMED_WINDOWS.filter(
    (name) => !(SAVED_WINDOWS as readonly string[]).includes(name),
);

/**
 * The windows, steps and comparisons of a valid definition that are run but not saved yet: the release before, which a
 * rollback brings back, couldn't read the dashboard. They can be saved once every release we can
 * go back to reads them.
 */
export function notSavedYet({
    parameters,
    blocks,
    checks,
}: Pick<DashboardDefinition, 'parameters' | 'blocks' | 'checks'>): SpecProblem[] {
    const problems: SpecProblem[] = [];
    const check = (window: unknown, path: Array<string | number>) => {
        if (NOT_SAVED.includes(window)) {
            const name = String(window);
            const message = `A dashboard can't be saved with "${name}" yet: a reader can choose it as the date range.`;
            problems.push(coded(specPath(path), 'window_not_saved', message, { window: name }));
        }
    };
    const walk = (node: unknown, path: Array<string | number>) => {
        if (!node || typeof node !== 'object') {
            return;
        }
        for (const [key, value] of Object.entries(node)) {
            const at = [...path, Array.isArray(node) ? Number(key) : key];
            if (key === 'window') {
                check(value, at);
            } else if (key === 'bucket' && value === AUTO_STEP) {
                const message = 'A dashboard can\'t be saved with "auto" steps yet: name a step, such as "month".';
                problems.push(coded(specPath(at), 'auto_step_not_saved', message));
            } else if (key === 'compare' && typeof value === 'string' && Object.hasOwn(node, 'source')) {
                const message = 'A dashboard can\'t be saved with "compare" over a table yet: use a comparison window.';
                problems.push(coded(specPath(at), 'compare_not_saved', message));
            } else if (key === 'limit' && ['source', 'metric', 'metrics'].some((one) => Object.hasOwn(node, one))) {
                // Also waits for the phone app. On a dashboard without metrics, 0.2.23 and older write the row of all
                // the others as "—", as they do a group without a value; and until an app says "20 of 137 shown", a
                // limit without that row looks like all there is, over a total of more. So not before 0.2.24, or the
                // app that says so if that is later, is out to the app's testers (it has no public release).
                const message = 'A dashboard can\'t be saved with a "limit" in a query yet.';
                problems.push(coded(specPath(at), 'limit_not_saved', message));
            } else if (key === 'windows' && Array.isArray(value)) {
                value.forEach((one, i) => check(one, [...at, i]));
            }
            walk(value, at);
        }
    };
    parameters?.forEach((param, i) => {
        if (param.kind === 'window') {
            check(param.default, ['parameters', i, 'default']);
            param.choices?.forEach((one, j) => check(one, ['parameters', i, 'choices', j]));
        }
    });
    walk(blocks, ['blocks']);
    walk(checks, ['checks']);
    return problems;
}

/** How deep a definition's JSON may nest: a filter's groups, a measure's arithmetic, with room to spare. */
const MAX_DEPTH = 32;

/**
 * The first part of `input` that no definition has, found without
 * recursion so a deep input can't overflow the stack: nesting deeper
 * than `MAX_DEPTH`, or an own `__proto__` key (which parsing would drop
 * silently while a reference to it still looks like a name).
 */
export function hostileJson(input: unknown): SpecProblem | null {
    const stack: Array<{ value: unknown; path: Array<string | number> }> = [{ value: input, path: [] }];
    while (stack.length) {
        const { value, path } = stack.pop()!;
        if (!value || typeof value !== 'object') {
            continue;
        }
        if (path.length > MAX_DEPTH) {
            return coded(specPath(path.slice(0, MAX_DEPTH)), 'too_deep', `Nest at most ${MAX_DEPTH} levels deep.`, {
                max: MAX_DEPTH,
            });
        }
        if (Array.isArray(value)) {
            value.forEach((item, i) => stack.push({ value: item, path: [...path, i] }));
            continue;
        }
        for (const key of Object.keys(value)) {
            if (key === '__proto__') {
                return coded(specPath([...path, key]), 'reserved_name', '"__proto__" is a reserved name.');
            }
            stack.push({ value: (value as Record<string, unknown>)[key], path: [...path, key] });
        }
    }
    return null;
}

/** A string's length in UTF-8 bytes, as it is stored and sent. */
export function utf8Length(text: string): number {
    let bytes = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        // A surrogate pair is one 4-byte character: 2 bytes for each half.
        bytes += code < 0x80 ? 1 : code < 0x800 || (code >= 0xd800 && code <= 0xdfff) ? 2 : 3;
    }
    return bytes;
}

/** The rules between a well-shaped definition's parts. */
/** Where `node` holds a `$param` or `$switch` (an own key), depth-first. Definitions are depth-checked first. */
function slotPaths(node: unknown, path: Array<string | number>): Array<Array<string | number>> {
    if (Array.isArray(node)) {
        return node.flatMap((item, i) => slotPaths(item, [...path, i]));
    }
    if (typeof node !== 'object' || node === null) {
        return [];
    }
    if (Object.hasOwn(node, '$param') || Object.hasOwn(node, '$switch')) {
        return [path];
    }
    return Object.entries(node).flatMap(([k, v]) => slotPaths(v, [...path, k]));
}

export function definitionProblems(def: DashboardDefinition): SpecProblem[] {
    const problems: SpecProblem[] = [];
    const problem = (
        path: Array<string | number>,
        code: string,
        message: string,
        params?: Record<string, string | number>,
    ) => problems.push(coded(specPath(path), code, message, params));
    const blocks = Object.keys(def.blocks);
    const checks = new Map((def.checks ?? []).map((c) => [c.name, c] as const));
    const params = def.parameters ?? [];

    if (Object.keys(def.sources).length > DASHBOARD_LIMITS.sources) {
        problem(['sources'], 'sources_max', `Use at most ${DASHBOARD_LIMITS.sources} sources.`, {
            max: DASHBOARD_LIMITS.sources,
        });
    }
    if (blocks.length > DASHBOARD_LIMITS.blocks) {
        problem(['blocks'], 'blocks_max', `Use at most ${DASHBOARD_LIMITS.blocks} blocks.`, {
            max: DASHBOARD_LIMITS.blocks,
        });
    }
    // A source's verified filter is fixed: what a viewer picks goes in a block's filter.
    for (const [name, source] of Object.entries(def.sources)) {
        if (source.verified !== undefined) {
            for (const at of slotPaths(source.verified, ['sources', name, 'verified'])) {
                problem(
                    at,
                    'verified_fixed',
                    'A source’s verified filter is fixed: put a parameter or switch in a block’s filter instead.',
                );
            }
        }
    }
    const twice = (names: string[], path: string, code: string, what: string) => {
        const seen = new Set<string>();
        names.forEach((n, i) =>
            seen.has(n)
                ? problem([path, i, 'name'], code, `The ${what} "${n}" is named twice.`, { name: n })
                : seen.add(n),
        );
    };
    twice(
        params.map((p) => p.name),
        'parameters',
        'parameter_twice',
        'parameter',
    );
    twice(
        (def.checks ?? []).map((c) => c.name),
        'checks',
        'check_twice',
        'check',
    );

    params.forEach((p, i) => {
        if (p.kind === 'choice') {
            const values = p.choices.map((c) => c.value);
            if (new Set(values).size !== values.length) {
                problem(['parameters', i, 'choices'], 'choice_values_unique', 'Each choice needs its own value.');
            }
            if (!values.includes(p.default)) {
                problem(
                    ['parameters', i, 'default'],
                    'default_not_choice',
                    `"${p.default}" isn't one of the choices.`,
                    {
                        value: p.default,
                    },
                );
            }
        } else if (
            p.kind === 'window' &&
            p.choices &&
            !(typeof p.default === 'string' && p.choices.includes(p.default))
        ) {
            problem(['parameters', i, 'default'], 'default_in_choices', 'The default must be one of the choices.');
        } else if (p.kind === 'date_range' && p.default[0] > p.default[1]) {
            problem(
                ['parameters', i, 'default'],
                'date_range_order',
                'A date range runs from the earlier date to the later one.',
            );
        }
    });

    // Layout: every block placed exactly once, every placed name a block.
    const placed = new Map<string, number>();
    def.layout.rows.forEach((row, r) => {
        if (row.widths && row.widths.length !== row.blocks.length) {
            problem(['layout', 'rows', r, 'widths'], 'widths_per_block', 'Give one width per block, or none.');
        }
        row.blocks.forEach((name, b) => {
            if (!Object.hasOwn(def.blocks, name)) {
                problem(['layout', 'rows', r, 'blocks', b], 'no_block', `There is no block "${name}".`, { name });
            } else if (placed.has(name)) {
                problem(
                    ['layout', 'rows', r, 'blocks', b],
                    'block_placed_twice',
                    `"${name}" is already in row ${placed.get(name)! + 1}.`,
                    { name, row: placed.get(name)! + 1 },
                );
            } else {
                placed.set(name, r);
            }
        });
    });
    for (const name of blocks) {
        if (!placed.has(name)) {
            problem(['blocks', name], 'block_not_in_layout', `"${name}" isn't in the layout.`, { name });
        }
    }

    const knownCheck = (path: Array<string | number>, name: string) => {
        if (!checks.has(name)) {
            problem(path, 'no_check', `There is no check "${name}".`, { name });
        }
    };
    const condition = (path: Array<string | number>, cond: BlockCondition) => {
        const group = 'all' in cond ? 'all' : 'any' in cond ? 'any' : null;
        const leaves = 'all' in cond ? cond.all : 'any' in cond ? cond.any : [cond];
        leaves.forEach((leaf, i) => {
            const at = group ? [...path, group, i] : path;
            if ('check' in leaf) {
                knownCheck([...at, 'check'], leaf.check);
            } else {
                const owner = leaf.measure.split('.')[0]!;
                const block = Object.hasOwn(def.blocks, owner) ? def.blocks[owner] : undefined;
                if (!block || !('query' in block)) {
                    problem([...at, 'measure'], 'not_query_block', `"${owner}" isn't a block with a query.`, {
                        name: owner,
                    });
                }
            }
        });
    };

    /** A Markdown's `{{ … }}`: a column of a block with a query, or one of a check's figures. */
    const bindings = (path: Array<string | number>, markdown: string | undefined) => {
        for (const ref of bindingRefs(markdown ?? '')) {
            const [kind, owner = ''] = ref.split('.');
            const block = kind === 'tile' && Object.hasOwn(def.blocks, owner) ? def.blocks[owner] : undefined;
            if (kind === 'tile' ? !block || !('query' in block) : kind !== 'check' || !checks.has(owner)) {
                problem(path, 'binding_unknown', `"{{ ${ref} }}" names no block or check of this dashboard.`, {
                    written: `{{ ${ref} }}`,
                });
            } else if (
                kind === 'tile'
                    ? !parseBinding(ref)
                    : !checkFigures(checks.get(owner)!).includes(ref.slice(owner.length + 7))
            ) {
                if (kind === 'tile') {
                    problem(
                        path,
                        'binding_tile_figure',
                        `"{{ ${ref} }}" names no figure: write {{ tile.${owner}.<column> }}.`,
                        {
                            written: `{{ ${ref} }}`,
                            example: `{{ tile.${owner}.<column> }}`,
                        },
                    );
                } else {
                    const figures = figureList(checkFigures(checks.get(owner)!));
                    problem(
                        path,
                        'binding_check_figure',
                        `"{{ ${ref} }}" names no figure: write {{ check.${owner}.<figure> }}, where the figure is ${figures}.`,
                        {
                            written: `{{ ${ref} }}`,
                            example: `{{ check.${owner}.<figure> }}`,
                            figures: checkFigures(checks.get(owner)!).join(', '),
                        },
                    );
                }
            }
        }
    };

    for (const [name, block] of Object.entries(def.blocks)) {
        const at = ['blocks', name];
        block.unverifiedWhen?.forEach((c, i) => knownCheck([...at, 'unverifiedWhen', i], c));
        if ('query' in block) {
            const query = block.query;
            const shared = sharedBlock(query);
            if (shared !== undefined) {
                const other = Object.hasOwn(def.blocks, shared) ? def.blocks[shared] : undefined;
                if (!other || !('query' in other)) {
                    problem([...at, 'query', 'block'], 'not_query_block', `"${shared}" isn't a block with a query.`, {
                        name: shared,
                    });
                } else if (sharedBlock(other.query) !== undefined) {
                    problem(
                        [...at, 'query', 'block'],
                        'shared_chain',
                        `"${shared}" reads another block's query; name that block instead.`,
                        { name: shared },
                    );
                }
            } else {
                problems.push(...blockQueryProblems(def, query as SourceQuery, [...at, 'query']));
            }
        }
        /** The query whose answer it shows. */
        const own = blockSource(def, name);
        const axis =
            'bucket' in block ? ['bucket'] : block.type === 'table' && block.label.bucket ? ['label', 'bucket'] : null;
        if (axis && own && isAutoStep(own.query)) {
            const message = 'Leave this out: the step of an "auto" bucket comes with the answer.';
            problem([...at, ...axis], 'auto_step_axis', message);
        }
        if (block.type === 'table' && block.detail && isAutoStep(block.detail.query)) {
            const message = 'Name a step here: "auto" is for the rows of the table itself.';
            problem([...at, 'detail', 'query', 'time', 'bucket'], 'auto_step_detail', message);
        }
        if (block.type === 'table' && block.detail && Object.hasOwn(block.detail.query, 'compare')) {
            const message = 'A row opens to its own dates alone: compare in the table itself.';
            problem([...at, 'detail', 'query', 'compare'], 'compare_detail', message);
        }
        if (block.type === 'table' && block.detail && Object.hasOwn(block.detail.query, 'limit')) {
            const message = 'A row opens to all of its rows: put the limit in the table itself.';
            problem([...at, 'detail', 'query', 'limit'], 'limit_detail', message);
        }
        switch (block.type) {
            case 'tiles':
                if (block.tiles.filter((t) => t.highlight).length > 1) {
                    problem([...at, 'tiles'], 'one_highlight', 'Highlight one tile at most.');
                }
                block.tiles.forEach((tile, i) => {
                    if (tile.spark) {
                        const other = Object.hasOwn(def.blocks, tile.spark.block)
                            ? def.blocks[tile.spark.block]
                            : undefined;
                        if (!other || !('query' in other)) {
                            problem(
                                [...at, 'tiles', i, 'spark', 'block'],
                                'not_query_block',
                                `"${tile.spark.block}" isn't a block with a query.`,
                                { name: tile.spark.block },
                            );
                        }
                    }
                    if (tile.warnWhen) {
                        condition([...at, 'tiles', i, 'warnWhen'], tile.warnWhen);
                    }
                });
                break;
            case 'bar':
            case 'line':
                if (
                    block.table &&
                    !(Object.hasOwn(def.blocks, block.table) && def.blocks[block.table]!.type === 'table')
                ) {
                    problem([...at, 'table'], 'not_table_block', `"${block.table}" isn't a table block.`, {
                        name: block.table,
                    });
                }
                break;
            case 'table':
                if (block.detail) {
                    problems.push(...blockQueryProblems(def, block.detail.query, [...at, 'detail', 'query']));
                }
                break;
            case 'checks':
                block.checks.forEach((c, i) => knownCheck([...at, 'checks', i], c));
                block.gaps?.forEach((c, i) => {
                    knownCheck([...at, 'gaps', i], c);
                    if (checks.get(c) && checks.get(c)!.severity !== 'info') {
                        problem(
                            [...at, 'gaps', i],
                            'gap_not_info',
                            `"${c}" isn't an informational check (severity "info").`,
                            {
                                name: c,
                            },
                        );
                    }
                });
                break;
            case 'status':
                block.checks.forEach((c, i) => knownCheck([...at, 'checks', i], c));
                break;
            case 'callout':
                if (block.visibleWhen) {
                    condition([...at, 'visibleWhen'], block.visibleWhen);
                }
                bindings([...at, 'markdown'], block.markdown);
                break;
            case 'text':
            case 'notes':
                bindings([...at, 'markdown'], block.markdown);
                break;
        }
    }

    (def.checks ?? []).forEach((check, i) => {
        if (check.severity === 'info' && check.onFail === 'block') {
            problem(
                ['checks', i, 'onFail'],
                'info_never_blocks',
                `"${check.name}" is informational (severity "info"), so it can't block publishing: remove one of the two.`,
                { name: check.name },
            );
        }
        for (const side of checkSides(check, i)) {
            const found = blockQueryProblems(def, side.query, side.path).flatMap((p) => {
                const path = side.own(p.path);
                return path === undefined ? [] : [{ ...p, path }];
            });
            problems.push(...uniqueProblems(found));
        }
    });

    return problems;
}

/**
 * A check's sides as block queries, each with its place in the definition
 * (`checks[i].compare.left`, `checks[i].count`) and `own`, which moves a
 * problem's path from the measures the query is made of to what the author
 * wrote: `measure` for a comparison, `where` (or the count) for a count,
 * `where` or `of` for a share, `field` for a newest date. Undefined for a problem another measure of
 * the same query reports.
 */
export function checkSides(check: DashboardCheck, i: number) {
    return checkSideNames(check).map((side) => {
        const path: Array<string | number> = [
            'checks',
            i,
            ...(side === 'left' || side === 'right' ? ['compare', side] : [side]),
        ];
        const at = specPath(path);
        const own = (problemPath: string): string | undefined => {
            if (side === 'count') {
                return problemPath
                    .replace(`${at}.measures[1].where`, `${at}.where`)
                    .replace(`${at}.measures[1]`, `${at}.where`)
                    .replace(/\.measures\[0\].*$/, '');
            }
            if (side === 'share') {
                // `checkQuery`'s measures: rows, unmatched, whole, part, lowest, highest.
                const [, n, rest = ''] =
                    /^\.measures\[(\d)\](.*)$/.exec(problemPath.startsWith(at) ? problemPath.slice(at.length) : '') ??
                    [];
                return n === undefined
                    ? problemPath
                    : n === '1'
                      ? `${at}.where${rest.replace(/^\.where/, '')}`
                      : n === '2'
                        ? `${at}.of${rest}`
                        : undefined;
            }
            if (side === 'fresh') {
                // The time field reports a field that isn't a date; the measure, only one that isn't a name.
                const path = problemPath
                    .replace(`${at}.time.field`, `${at}.field`)
                    .replace(`${at}.measures[0].field`, `${at}.field`);
                return path.startsWith(`${at}.measures`) ? undefined : path;
            }
            return problemPath.replace(`${at}.measures[0]`, `${at}.measure`);
        };
        return { side, path, own, query: checkQuery(check, side) };
    });
}

/** The `{{ name }}` references in a text block's Markdown. */
export function bindingRefs(text: string): string[] {
    return [...text.matchAll(/\{\{\s*([A-Za-z0-9_.:-]{1,128})\s*\}\}/g)].map((m) => m[1]!);
}

/** The figures a check's binding can name. */
export const CHECK_FIGURES = [
    'left',
    'right',
    'difference',
    'tolerance',
    'rows',
    'unmatched',
    'share',
    'max',
    'newest',
    'limit',
] as const;

/** Figures for a message, in English (clients translate the codes): "left", "right" or "difference". */
const figureList = (names: readonly string[]) =>
    listFormat({ type: 'disjunction' }, 'en-US').format(names.map((n) => `"${n}"`));

/** The figures a check answers: a comparison's sides and difference, a count's rows, a share, its limit and its rows, or the newest date and the oldest allowed. */
export function checkFigures(check: DashboardCheck): readonly string[] {
    if ('compare' in check) {
        return ['left', 'right', 'difference', 'tolerance'];
    }
    if ('fresh' in check) {
        return ['newest', 'limit'];
    }
    return 'count' in check ? ['rows', 'unmatched'] : ['share', 'max', 'rows', 'unmatched'];
}

/** A text's binding: `tile.<block>.<column>` or `check.<name>.<figure>`; `undefined` for any other shape. */
export type Binding =
    | { kind: 'tile'; block: string; column: string }
    | { kind: 'check'; check: string; figure: (typeof CHECK_FIGURES)[number] };

export function parseBinding(ref: string): Binding | undefined {
    const [kind, owner, ...rest] = ref.split('.');
    if (!owner || !rest.length) {
        return undefined;
    }
    if (kind === 'tile') {
        return { kind, block: owner, column: rest.join('.') };
    }
    const figure = rest[0] as (typeof CHECK_FIGURES)[number];
    return kind === 'check' && rest.length === 1 && CHECK_FIGURES.includes(figure)
        ? { kind, check: owner, figure }
        : undefined;
}

// Reading ---------------------------------------------------------------------

/** A block this client can't show: its type and title, kept so it is never silently dropped. */
export interface UnsupportedBlock {
    type: 'unsupported';
    /** The type the definition gave it. */
    was: string;
    title: string;
}

export interface ReadDefinition extends Omit<DashboardDefinition, 'blocks' | 'sources' | 'layout' | 'timeZone'> {
    timeZone?: string;
    /** Sources as stored; a client doesn't read them, the server runs every query. */
    sources: Record<string, unknown>;
    layout: { rows: Array<{ blocks: string[]; widths?: number[] }> };
    blocks: Record<string, DashboardBlock | UnsupportedBlock>;
}

// What a client reads: every part a later schema may add to is open.
const wireDefinition = z
    .object({
        schema: z.number().int().min(1),
        title: z.string(),
        description: z.string().optional(),
        timeZone: z.string().optional(),
        sources: z.record(z.string(), z.unknown()),
        parameters: z.array(z.unknown()).optional(),
        layout: z
            .object({
                rows: z.array(
                    z.object({ blocks: z.array(z.string()), widths: z.array(z.number()).optional() }).loose(),
                ),
            })
            .loose(),
        blocks: z.record(z.string(), z.object({ type: z.string(), title: z.string() }).loose()),
        checks: z.array(z.unknown()).optional(),
    })
    .loose();

/**
 * A stored definition as a client reads it: blocks, parameters and
 * checks it can't read are kept as `unsupported` blocks or left out
 * (a parameter it can't show takes its default on the server), so a
 * newer server's definition still opens. `null` when even the frame
 * doesn't parse.
 */
export function readDashboardDefinition(input: unknown): ReadDefinition | null {
    if (hostileJson(input)) {
        return null;
    }
    const parsed = wireDefinition.safeParse(input);
    if (!parsed.success) {
        return null;
    }
    const wire = parsed.data;
    const blocks: ReadDefinition['blocks'] = {};
    for (const [name, raw] of Object.entries(wire.blocks)) {
        const block = dashboardBlock.safeParse(raw);
        blocks[name] = block.success ? block.data : { type: 'unsupported', was: raw.type, title: raw.title };
    }
    const keep = <T>(items: unknown[] | undefined, schema: z.ZodType<T>) =>
        (items ?? []).flatMap((item) => {
            const one = schema.safeParse(item);
            return one.success ? [one.data] : [];
        });
    return {
        schema: DASHBOARDS_SCHEMA,
        title: wire.title,
        ...(wire.description === undefined ? {} : { description: wire.description }),
        ...(wire.timeZone === undefined ? {} : { timeZone: wire.timeZone }),
        sources: wire.sources,
        parameters: keep(wire.parameters, dashboardParam),
        layout: {
            rows: wire.layout.rows.map((row) => ({
                blocks: row.blocks,
                ...(row.widths && row.widths.length === row.blocks.length ? { widths: row.widths } : {}),
            })),
        },
        blocks,
        checks: keep(wire.checks, dashboardCheck),
    };
}
