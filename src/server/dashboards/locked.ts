import { dashboardBlock } from '@socio/shared/dashboards/definition';
import { isMetricQuery } from '@socio/shared/dashboards/metric-refs';
import { defaultParams, isSwitch, usedParams, type ParamValues } from '@socio/shared/dashboards/resolve';

/**
 * A stored definition for someone who can open the dashboard but reads only
 * some of its data. How a block over the rest is worked out says things of that
 * data: the names of its tables and columns, and the values it filters by. Such
 * a block keeps what its author wrote for people to read, and a query that says
 * nothing in place of its own, so every client still draws it, locked.
 */
const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const HIDDEN = { dataset: 'hidden', table: 'hidden' };

/** Where a block names a column of its answer, or a measure, which is often called after one. */
const COLUMN_KEYS = new Set(['column', 'field', 'x', 'measure', 'comparison']);

/** `value` with every column it names called `c1`, `c2` and so on. */
function unnamed(value: unknown, names = new Map<string, string>()): unknown {
    if (Array.isArray(value)) {
        return value.map((item) => unnamed(item, names));
    }
    if (!isObject(value)) {
        return value;
    }
    return Object.fromEntries(
        Object.entries(value).map(([key, inner]) => {
            if (key === 'visibleWhen' || key === 'spark') {
                // Another block's figure, which `quiet` has seen to.
                return [key, inner];
            }
            if (!COLUMN_KEYS.has(key) || typeof inner !== 'string') {
                return [key, unnamed(inner, names)];
            }
            const name = names.get(inner) ?? `c${names.size + 1}`;
            names.set(inner, name);
            return [key, name];
        }),
    );
}

/** The figure a Markdown shows of a block: `{{ tile.<block>.<column> }}`. */
const FIGURE = /(\{\{\s*tile\.)([^.\s}]+)\.([^\s}]+)/g;

/**
 * `blocks` without what they say of the figures of a locked one: the numbers a
 * condition compares them with, and what `called` calls them otherwise. No such
 * condition holds for this person. A locked tile has no warnings of its own.
 */
export function quiet(
    blocks: Readonly<Record<string, unknown>>,
    isLocked: (block: string) => boolean,
    called: (figure: string) => string,
): Record<string, unknown> {
    const unmet = (value: unknown): unknown => {
        if (Array.isArray(value)) {
            return value.map(unmet);
        }
        if (!isObject(value)) {
            return value;
        }
        const [of = '', ...figure] = typeof value.measure === 'string' ? value.measure.split('.') : [];
        return figure.length && isLocked(of)
            ? { measure: `${of}.${called(figure.join('.'))}`, eq: 0 }
            : Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, unmet(inner)]));
    };
    const quietTile = (tile: unknown, own: boolean) => {
        if (!isObject(tile)) {
            return tile;
        }
        const { warnWhen, spark, ...rest } = tile;
        const from = isObject(spark) && typeof spark.block === 'string' && isLocked(spark.block);
        return {
            ...rest,
            ...(spark === undefined
                ? {}
                : { spark: from ? { ...spark, measure: called(String(spark.measure)) } : spark }),
            ...(warnWhen === undefined || own ? {} : { warnWhen: unmet(warnWhen) }),
        };
    };
    return Object.fromEntries(
        Object.entries(blocks).map(([name, block]) => {
            if (!isObject(block)) {
                return [name, block];
            }
            const { tiles, visibleWhen, markdown } = block;
            return [
                name,
                {
                    ...block,
                    ...(visibleWhen === undefined ? {} : { visibleWhen: unmet(visibleWhen) }),
                    ...(Array.isArray(tiles) ? { tiles: tiles.map((tile) => quietTile(tile, isLocked(name))) } : {}),
                    ...(typeof markdown === 'string'
                        ? {
                              markdown: markdown.replace(FIGURE, (written, start: string, of: string, figure: string) =>
                                  isLocked(of) ? `${start}${of}.${called(figure)}` : written,
                              ),
                          }
                        : {}),
                },
            ];
        }),
    );
}

export interface LockedForm {
    definition: unknown;
    /** The blocks it is locked for, and `<block>.detail` for a table whose rows alone open to such data. */
    locked: string[];
    /** The checks over such data, by name. */
    checks: string[];
}

/** What this server knows of a definition; a newer one's more may say how a locked block is worked out. */
const KNOWN = new Set([
    'schema',
    'title',
    'description',
    'timeZone',
    'sources',
    'parameters',
    'metrics',
    'layout',
    'blocks',
    'checks',
]);

/**
 * `definition` for a reader who reads the datasets that `reads` says; the same
 * object when that is all of them. `unread`: it uses metrics in a form this
 * server can't read, saved by a newer one, so whose data they are over isn't
 * known, and all that uses them is locked.
 */
export function lockedForm(definition: unknown, reads: (dataset: string) => boolean, unread = false): LockedForm {
    const whole = { definition, locked: [], checks: [] };
    if (!isObject(definition) || !isObject(definition.sources) || !isObject(definition.blocks)) {
        return whole;
    }
    const sources = Object.entries(definition.sources);
    const closed = new Set(
        sources.flatMap(([name, source]) =>
            isObject(source) && typeof source.dataset === 'string' && !reads(source.dataset) ? [name] : [],
        ),
    );
    if (!closed.size && !unread) {
        return whole;
    }
    let hidden = 'hidden';
    for (let n = 2; Object.hasOwn(definition.sources, hidden) && !closed.has(hidden); n++) {
        hidden = `hidden_${n}`;
    }
    const { blocks } = definition;
    /** Whether a query, or the other block's it borrows, reads what this person can't. */
    const over = (query: unknown): boolean => {
        const other = isObject(query) && typeof query.block === 'string' ? blocks[query.block] : undefined;
        const from = isObject(other) ? other.query : query;
        return (
            isObject(from) &&
            ((typeof from.source === 'string' && closed.has(from.source)) || (unread && isMetricQuery(from)))
        );
    };
    /** Whether anything in `value` reads such data, wherever a newer form says it. */
    const names = (value: unknown): boolean =>
        Array.isArray(value)
            ? value.some(names)
            : isObject(value) &&
              ((typeof value.source === 'string' && closed.has(value.source)) ||
                  (unread && isMetricQuery(value)) ||
                  Object.values(value).some(names));
    /** A locked block as every client draws it; of one this server can't read, only what it is and its words. */
    const readable = (block: Record<string, unknown>) =>
        dashboardBlock.safeParse(block).success
            ? block
            : Object.fromEntries(
                  Object.entries(block).filter(([key]) => ['type', 'title', 'description'].includes(key)),
              );
    const isLocked = (name: string) => {
        const block = Object.hasOwn(blocks, name) ? blocks[name] : undefined;
        return isObject(block) && over(block.query);
    };
    /** A block, or what a row opens to. Its dates stay: they are the page's, not the data's. */
    const lock = ({ query, ...shown }: Record<string, unknown>) => {
        const { block, window, time } = query as Record<string, unknown>;
        const bucket = isObject(time) ? time.bucket : undefined;
        return {
            ...(unnamed(shown) as Record<string, unknown>),
            query:
                block === undefined
                    ? {
                          source: hidden,
                          measures: [{ name: 'c1', op: 'count' }],
                          ...(window === undefined
                              ? {}
                              : { window, time: { field: 'c2', ...(bucket === undefined ? {} : { bucket }) } }),
                      }
                    : { block },
        };
    };
    const locked: string[] = [];
    const shown = Object.entries(quiet(blocks, isLocked, () => 'c1')).map(([name, block]) => {
        if (!isObject(block)) {
            return [name, block];
        }
        const { detail, ...own } = block;
        const closedRows = isObject(detail) && over(detail.query);
        const rows = detail === undefined ? {} : { detail: closedRows ? lock(detail) : detail };
        if (isLocked(name)) {
            locked.push(name);
            // Nobody opens the rows of a table without any.
            return [name, readable({ ...lock(own), ...(isObject(detail) ? { detail: lock(detail) } : {}) })];
        }
        if (closedRows) {
            locked.push(`${name}.detail`);
            return [name, readable({ ...own, ...rows })];
        }
        if (names(block)) {
            locked.push(name);
            const { type, title, description } = block;
            return [name, { type, title, ...(description === undefined ? {} : { description }) }];
        }
        return [name, { ...own, ...rows }];
    });
    /** A check's name and label: its result, which the run answers, says it couldn't be made. */
    const closedChecks: string[] = [];
    const checks = Array.isArray(definition.checks)
        ? definition.checks.map((check: unknown) => {
              if (!isObject(check) || !names(check)) {
                  return check;
              }
              const { name, label, severity } = check;
              if (typeof name === 'string') {
                  closedChecks.push(name);
              }
              return {
                  name,
                  label,
                  ...(severity === undefined ? {} : { severity }),
                  count: { source: hidden, where: { field: 'c1', op: 'is_not_empty' }, expect: 'zero' },
              };
          })
        : undefined;
    return {
        definition: {
            ...Object.fromEntries(
                Object.entries(definition).filter(([key]) => KNOWN.has(key) && !(unread && key === 'metrics')),
            ),
            sources: Object.fromEntries([...sources.filter(([name]) => !closed.has(name)), [hidden, HIDDEN]]),
            blocks: Object.fromEntries(shown),
            ...(checks ? { checks } : {}),
        },
        locked,
        checks: closedChecks,
    };
}

/** `value` with each switch by one of `names` as it is with that control's default. */
function settled(value: unknown, names: ReadonlySet<string>, defaults: ParamValues): unknown {
    if (Array.isArray(value)) {
        return value.map((item) => settled(item, names, defaults));
    }
    if (!isObject(value)) {
        return value;
    }
    if (isSwitch(value) && names.has(value.$switch) && isObject(value.cases)) {
        const chosen = String(defaults[value.$switch]);
        return settled(Object.hasOwn(value.cases, chosen) ? value.cases[chosen] : undefined, names, defaults);
    }
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, settled(inner, names, defaults)]));
}

type Controlled = { parameters?: unknown; blocks: Record<string, unknown>; checks?: unknown };
const isControlled = (value: unknown): value is Controlled =>
    isObject(value) && isObject(value.blocks) && Array.isArray(value.parameters);

/** `definition` with the switches by `names` settled in its `locked` blocks (`LockedForm.locked`). */
const settledIn = <T extends Controlled>(definition: T, locked: readonly string[], names: ReadonlySet<string>): T => {
    const defaults = defaultParams(definition as Parameters<typeof defaultParams>[0]);
    const blocks = Object.entries(definition.blocks).map(([name, block]) => {
        if (locked.includes(name)) {
            return [name, settled(block, names, defaults)];
        }
        return locked.includes(`${name}.detail`) && isObject(block)
            ? [name, { ...block, detail: settled(block.detail, names, defaults) }]
            : [name, block];
    });
    return { ...definition, blocks: Object.fromEntries(blocks) };
};

/**
 * The controls above a dashboard that only its locked blocks and checks use, by
 * name: their choices are values of the data this person can't read. `shown` is
 * what they get of `whole`. A control something else uses stays, and so does any
 * for dates.
 */
export function lockedControls(whole: unknown, shown: unknown, locked: readonly string[]): ReadonlySet<string> {
    if (!isControlled(whole) || !isControlled(shown)) {
        return new Set();
    }
    const dates = new Set(
        (whole.parameters as unknown[]).flatMap((one) =>
            isObject(one) && (one.kind === 'window' || one.kind === 'date_range') ? [one.name] : [],
        ),
    );
    const used = new Set([...usedParams([whole.blocks, whole.checks])].filter((name) => !dates.has(name)));
    const rest = settledIn(shown, locked, used);
    const left = usedParams([rest.blocks, rest.checks]);
    return new Set([...used].filter((name) => !left.has(name)));
}

/** `shown` without the controls in `names`. */
export function withoutControls<T>(shown: T, locked: readonly string[], names: ReadonlySet<string>): T {
    if (!names.size || !isControlled(shown)) {
        return shown;
    }
    const parameters = (shown.parameters as unknown[]).filter(
        (one) => !(isObject(one) && typeof one.name === 'string' && names.has(one.name)),
    );
    return { ...settledIn(shown, locked, names), parameters };
}

/** A person's values without those of the controls in `names`. */
export const withoutValues = (values: ParamValues, names: ReadonlySet<string>): ParamValues =>
    names.size ? Object.fromEntries(Object.entries(values).filter(([name]) => !names.has(name))) : values;
