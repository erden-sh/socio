/**
 * The shared dataset views a service plugin's manifest declares on a table
 * of a `write` dataset need (`PluginDatasetTable.views`, CB-451): read
 * and checked when the manifest is parsed, so a bad one is refused then.
 * Install, enable and update create each one once (the data space).
 */
import { specPath, type FilterNode, type QueryGroup, type QuerySegment } from '../dataset-query/spec.js';
import { viewDefinition, viewDefinitionProblems } from '../dataset-views/definition.js';
import { DATASET_VIEWS_SCHEMA } from '../dataset-views/schema.js';

import type { PluginDatasetTable, PluginDatasetView } from './plugins.js';

/** The most views one declared table lists. */
export const PLUGIN_TABLE_VIEWS_MAX = 20;
/** A declared view's `key`: the plugin's stable handle for it, unique within its table. */
export const PLUGIN_VIEW_KEY = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;

/** The field kinds a layout's field option takes, as the server checks them against the table. */
const LAYOUT_KINDS: Record<string, { layout: string; kinds: readonly string[] }> = {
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

/**
 * A declared table's `views`: each a view definition in the view
 * contract's shape (`viewDefinition`) without `id`, `version`, `dataset`
 * or `table`, plus its `key`. Always shared: `visibility` is absent or
 * `dataset`. `query` and `options` default to `{}`; `fields` absent means
 * every field of the table when the view is created. Checked whole: the
 * strict schema, the rules between its parts, and that every field it
 * names is a declared column (and, where the column declares a field
 * kind, a kind its layout takes). Throws the first problem, with `from`.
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
        const problem = viewDefinitionProblems(parsed.data)[0];
        if (problem) {
            throw new Error(`${named} ${problem.path.replace(/^\$\.?/, '')}: ${problem.message}`);
        }
        const view = parsed.data;
        for (const [field, path] of namedFields(view)) {
            if (!columns.has(field)) {
                throw new Error(`${named} ${path}: the table declares no column ${field.slice(0, 128)}.`);
            }
        }
        for (const [option, rule] of Object.entries(LAYOUT_KINDS)) {
            const field = view.options[option as keyof typeof view.options];
            const kind = typeof field === 'string' ? columns.get(field)?.field?.kind : undefined;
            if (view.layout === rule.layout && kind !== undefined && !rule.kinds.includes(kind)) {
                throw new Error(
                    `${named} options.${option}: ${field as string} is a ${kind} field; a ${rule.layout} takes ${rule.kinds.join(', ')}.`,
                );
            }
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
