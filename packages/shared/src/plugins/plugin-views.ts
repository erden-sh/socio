/**
 * The shared dataset views a service plugin's manifest declares on a table
 * of a `write` dataset need (`PluginDatasetTable.views`, CB-451): read
 * and checked when the manifest is parsed, so a bad one is refused then.
 * Install, enable and update create each one once (the data space).
 */
import {
    GROUPABLE_KINDS,
    inferFieldKind,
    NUMBER_KINDS,
    SORTABLE_KINDS,
    typeKind,
    type FieldKind,
} from '../dataset-query/kinds.js';
import { operatorsFor } from '../dataset-query/operators.js';
import {
    specPath,
    type FilterCondition,
    type FilterNode,
    type QueryGroup,
    type QuerySegment,
} from '../dataset-query/spec.js';
import { viewDefinition, viewDefinitionProblems } from '../dataset-views/definition.js';
import { DATASET_VIEWS_SCHEMA } from '../dataset-views/schema.js';

import type { PluginDatasetTable, PluginDatasetView } from './plugins.js';

/** The most views one declared table lists. */
export const PLUGIN_TABLE_VIEWS_MAX = 20;
/** A declared view's `key`: the plugin's stable handle for it, unique within its table. */
export const PLUGIN_VIEW_KEY = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;

/** The field kinds a layout's field option takes, as the server checks them against the table. */
const LAYOUT_KINDS: Record<string, { layout: string; kinds: readonly FieldKind[] }> = {
    groupField: { layout: 'board', kinds: ['select', 'person', 'checkbox'] },
    dateField: { layout: 'calendar', kinds: ['date', 'datetime'] },
    endField: { layout: 'calendar', kinds: ['date', 'datetime'] },
    cardCover: { layout: 'gallery', kinds: ['file'] },
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/** Every field a filter names, with its path. */
function filterFields(node: FilterNode | undefined, path: string, out: Array<[string, string]>) {
    if (!node) {
        return;
    }
    if ('field' in node) {
        out.push([node.field, `${path}.field`]);
    } else if ('all' in node) {
        node.all.forEach((child, i) => filterFields(child, `${path}.all[${i}]`, out));
    } else {
        node.any.forEach((child, i) => filterFields(child, `${path}.any[${i}]`, out));
    }
}

/** Every field a definition names, with its path: what must be a column of the table. */
function namedFields(view: Omit<PluginDatasetView, 'key'>): Array<[string, string]> {
    const out: Array<[string, string]> = [];
    view.fields?.forEach((f, i) => out.push([f.field, `fields[${i}].field`]));
    for (const option of ['titleField', 'groupField', 'dateField', 'endField', 'cardCover'] as const) {
        const field = view.options?.[option];
        if (typeof field === 'string') {
            out.push([field, `options.${option}`]);
        }
    }
    for (const field of Object.keys(view.totals ?? {})) {
        out.push([field, `totals.${field}`]);
    }
    filterFields(view.query?.filter, 'query.filter', out);
    view.query?.sort?.forEach((s, i) => out.push([s.field, `query.sort[${i}].field`]));
    view.query?.groupBy?.forEach((g: QueryGroup, i) => {
        if ('field' in g) {
            out.push([g.field, `query.groupBy[${i}].field`]);
        }
    });
    const segments = view.query?.segments;
    (segments === undefined ? [] : Array.isArray(segments) ? segments : [segments]).forEach(
        (segment: QuerySegment, i) => {
            if (segment.field !== undefined) {
                out.push([segment.field, `query.segments[${i}].field`]);
            }
            segment.rules.forEach((rule, r) => filterFields(rule.when, `query.segments[${i}].rules[${r}].when`, out));
        },
    );
    return out;
}

type DeclaredColumn = PluginDatasetTable['columns'][number];

/** A declared column's kind, as the server reads it: its declared field's, else its type's. */
const kindOf = (column: DeclaredColumn): FieldKind =>
    column.field?.kind ?? inferFieldKind({ type: column.type ?? 'TEXT', primaryKey: column.primaryKey === true });
/** What an `id` column filters, groups and sorts as: its stored type's kind. */
const baseKindOf = (column: DeclaredColumn): FieldKind => typeKind(column.type ?? 'TEXT');

/** Every filter condition, with its path. */
function conditions(node: FilterNode | undefined, path: string, out: Array<[FilterCondition, string]>) {
    if (!node) {
        return;
    }
    if ('field' in node) {
        out.push([node, path]);
    } else if ('all' in node) {
        node.all.forEach((child, i) => conditions(child, `${path}.all[${i}]`, out));
    } else {
        node.any.forEach((child, i) => conditions(child, `${path}.any[${i}]`, out));
    }
}

/**
 * The first rule of the server's check that a view breaks against the
 * declared columns, as `path: message`, or nothing: each layout field's
 * kind, a board's columns and total, no `groupBy` on a board or calendar,
 * each total's kind, each filter's operator for its field's kind, and
 * which kinds group and sort. Every field it names is a declared column
 * (checked before). What only the live table knows is the server's.
 */
function semanticProblem(
    view: Omit<PluginDatasetView, 'key'>,
    columns: ReadonlyMap<string, DeclaredColumn>,
): string | undefined {
    const column = (name: string) => columns.get(name)!;
    for (const [option, rule] of Object.entries(LAYOUT_KINDS)) {
        const field = view.options[option as keyof typeof view.options];
        if (view.layout !== rule.layout || typeof field !== 'string') {
            continue;
        }
        const kind = kindOf(column(field));
        if (!rule.kinds.includes(kind)) {
            return `options.${option}: ${field} is a ${kind} field; a ${rule.layout} takes ${rule.kinds.join(', ')}.`;
        }
    }
    if ((view.layout === 'board' || view.layout === 'calendar') && view.query.groupBy?.length) {
        return `query.groupBy: a ${view.layout} isn't grouped by the query; leave out groupBy.`;
    }
    if (view.layout === 'board') {
        const group = column(view.options.groupField!);
        const kind = kindOf(group);
        const options = kind === 'select' ? group.field?.options?.map((option) => option.id) : undefined;
        for (const [i, { value }] of (view.options.columns ?? []).entries()) {
            const fits =
                value === null
                    ? kind !== 'checkbox'
                    : kind === 'checkbox'
                      ? typeof value === 'boolean'
                      : typeof value === 'string' && (!options || options.includes(value));
            if (!fits) {
                return `options.columns[${i}].value: ${JSON.stringify(value)} is not a column of a ${kind} board${kind === 'select' ? ' (one of its options, or null)' : ''}.`;
            }
        }
        const totals = Object.values(view.totals ?? {});
        if (totals.length > 1 || totals.some((op) => op !== 'sum')) {
            return 'totals: a board sums one number field per column: one total, a sum.';
        }
    }
    for (const [name, op] of Object.entries(view.totals ?? {})) {
        const kind = kindOf(column(name));
        if (['sum', 'avg', 'min', 'max'].includes(op) && !NUMBER_KINDS.includes(kind)) {
            return `totals.${name}: a ${op} totals a number field; ${name} is a ${kind} field.`;
        }
    }
    const found: Array<[FilterCondition, string]> = [];
    conditions(view.query.filter, 'query.filter', found);
    const segments = view.query.segments;
    (segments === undefined ? [] : Array.isArray(segments) ? segments : [segments]).forEach((segment, i) =>
        segment.rules.forEach((rule, r) => conditions(rule.when, `query.segments[${i}].rules[${r}].when`, found)),
    );
    for (const [condition, path] of found) {
        const declared = column(condition.field);
        const ops = operatorsFor(kindOf(declared), baseKindOf(declared));
        if (!ops.includes(condition.op)) {
            return `${path}.op: ${condition.op} doesn't fit the ${kindOf(declared)} field ${condition.field}; use one of ${ops.join(', ')}.`;
        }
    }
    for (const [i, group] of (view.query.groupBy ?? []).entries()) {
        if ('field' in group && !GROUPABLE_KINDS.includes(kindOf(column(group.field)))) {
            return `query.groupBy[${i}].field: a ${kindOf(column(group.field))} field can't be grouped on.`;
        }
    }
    for (const [i, sort] of (view.query.sort ?? []).entries()) {
        if (!SORTABLE_KINDS.includes(kindOf(column(sort.field)))) {
            return `query.sort[${i}].field: a ${kindOf(column(sort.field))} field can't be sorted on.`;
        }
    }
    return undefined;
}

/**
 * A declared table's `views`: each a view definition in the view
 * contract's shape (`viewDefinition`) without `id`, `version`, `dataset`
 * or `table`, plus its `key`. Always shared: `visibility` is absent or
 * `dataset`. `query` and `options` default to `{}`; `fields` absent means
 * every field of the table when the view is created. Checked whole: the
 * strict schema, the rules between its parts, that every field it names
 * is a declared column, and the server's rules against the declared
 * columns' kinds and options (`semanticProblem`). Throws the first
 * problem, with `from`.
 */
export function parsePluginTableViews(
    value: unknown,
    table: Pick<PluginDatasetTable, 'table' | 'columns'>,
    from: string,
): PluginDatasetView[] {
    const at = `${from} table ${table.table}`;
    if (!Array.isArray(value) || value.length > PLUGIN_TABLE_VIEWS_MAX) {
        throw new Error(`${at}: views must be a list of at most ${PLUGIN_TABLE_VIEWS_MAX}.`);
    }
    const columns = new Map(table.columns.map((column) => [column.name, column]));
    const keys = new Set<string>();
    return value.map((item) => {
        if (!isRecord(item)) {
            throw new Error(`${at}: a view is not an object.`);
        }
        const { key, ...rest } = item;
        if (typeof key !== 'string' || !PLUGIN_VIEW_KEY.test(key)) {
            throw new Error(
                `${at} view ${String(key).slice(0, 64)}: a key is 1 to 63 letters, digits, _, - or ., starting with a letter or digit.`,
            );
        }
        if (keys.has(key.toLowerCase())) {
            throw new Error(`${at} views: ${key} is listed twice.`);
        }
        keys.add(key.toLowerCase());
        const named = `${at} view ${key}`;
        for (const reserved of ['id', 'version', 'dataset', 'table'] as const) {
            if (Object.hasOwn(rest, reserved)) {
                throw new Error(`${named}: ${reserved} is not declared; Socio sets it.`);
            }
        }
        if (rest.visibility !== undefined && rest.visibility !== 'dataset') {
            throw new Error(`${named}: a plugin's views are shared, so visibility is "dataset" or absent.`);
        }
        const definition = {
            schema: DATASET_VIEWS_SCHEMA,
            query: {},
            options: {},
            ...rest,
            visibility: 'dataset',
            // Stand-ins for what Socio sets, so the contract's schema checks the rest.
            id: 'declared',
            version: 1,
            dataset: 'declared',
            table: table.table,
        };
        const listed = Object.hasOwn(rest, 'fields');
        const parsed = viewDefinition.safeParse(listed ? definition : { ...definition, fields: [] });
        if (!parsed.success) {
            const issue = parsed.error.issues[0]!;
            const path = specPath(issue.path).replace(/^\$\.?/, '');
            throw new Error(`${named}${path ? ` ${path}` : ''}: ${issue.message}`);
        }
        const rule = viewDefinitionProblems(parsed.data)[0];
        if (rule) {
            throw new Error(`${named} ${rule.path.replace(/^\$\.?/, '')}: ${rule.message}`);
        }
        const view = parsed.data;
        for (const [field, path] of namedFields(view)) {
            if (!columns.has(field)) {
                throw new Error(`${named} ${path}: the table declares no column ${field.slice(0, 128)}.`);
            }
        }
        const problem = semanticProblem(view, columns);
        if (problem) {
            throw new Error(`${named} ${problem}`);
        }
        const {
            id: _id,
            version: _version,
            dataset: _dataset,
            table: _table,
            schema: _schema,
            visibility: _visibility,
            ...declared
        } = view;
        const out: PluginDatasetView = { key, ...declared };
        if (!listed) {
            delete out.fields;
        }
        return out;
    });
}
