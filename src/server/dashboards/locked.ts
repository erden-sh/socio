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
            if (key === 'warnWhen') {
                // It names a figure by its block, which `unmet` has seen to.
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

export interface LockedForm {
    definition: unknown;
    /** The blocks it is locked for, and `<block>.detail` for a table whose rows alone open to such data. */
    locked: string[];
}

/** `definition` for a reader who reads the datasets that `reads` says; the same object when that is all of them. */
export function lockedForm(definition: unknown, reads: (dataset: string) => boolean): LockedForm {
    const whole = { definition, locked: [] };
    if (!isObject(definition) || !isObject(definition.sources) || !isObject(definition.blocks)) {
        return whole;
    }
    const sources = Object.entries(definition.sources);
    const closed = new Set(
        sources.flatMap(([name, source]) =>
            isObject(source) && typeof source.dataset === 'string' && !reads(source.dataset) ? [name] : [],
        ),
    );
    if (!closed.size) {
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
        return isObject(from) && typeof from.source === 'string' && closed.has(from.source);
    };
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
    /** Conditions on a locked block's figures, which never hold for this person, without the numbers they compare. */
    const unmet = (value: unknown): unknown => {
        if (Array.isArray(value)) {
            return value.map(unmet);
        }
        if (!isObject(value)) {
            return value;
        }
        const of = typeof value.measure === 'string' ? value.measure.split('.')[0]! : undefined;
        return of !== undefined && value.block === undefined && isLocked(of)
            ? { measure: `${of}.c1`, eq: 0 }
            : Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, unmet(inner)]));
    };
    const locked: string[] = [];
    const shown = Object.entries(blocks).map(([name, block]) => {
        if (!isObject(block)) {
            return [name, block];
        }
        const { tiles, visibleWhen, detail, ...rest } = block;
        const conditioned = {
            ...rest,
            ...(visibleWhen === undefined ? {} : { visibleWhen: unmet(visibleWhen) }),
            ...(Array.isArray(tiles)
                ? {
                      tiles: tiles.map((tile: unknown) =>
                          isObject(tile) && tile.warnWhen !== undefined
                              ? { ...tile, warnWhen: unmet(tile.warnWhen) }
                              : tile,
                      ),
                  }
                : {}),
        };
        const closedRows = isObject(detail) && over(detail.query);
        const rows = detail === undefined ? {} : { detail: closedRows ? lock(detail) : detail };
        if (isLocked(name)) {
            locked.push(name);
            // Nobody opens the rows of a table without any.
            return [name, { ...lock(conditioned), ...(isObject(detail) ? { detail: lock(detail) } : {}) }];
        }
        if (closedRows) {
            locked.push(`${name}.detail`);
        }
        return [name, { ...conditioned, ...rows }];
    });
    /** A check's name and label: its result, which the run answers, says it couldn't be made. */
    const checks = Array.isArray(definition.checks)
        ? definition.checks.map((check: unknown) => {
              if (!isObject(check) || !readsClosed(check, closed)) {
                  return check;
              }
              const { name, label, severity } = check;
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
            ...definition,
            sources: Object.fromEntries([...sources.filter(([name]) => !closed.has(name)), [hidden, HIDDEN]]),
            blocks: Object.fromEntries(shown),
            ...(checks ? { checks } : {}),
        },
        locked,
    };
}

/** Whether a check names one of these sources, on either of its sides. */
const readsClosed = (value: unknown, closed: ReadonlySet<string>): boolean =>
    Array.isArray(value)
        ? value.some((item) => readsClosed(item, closed))
        : isObject(value) &&
          ((typeof value.source === 'string' && closed.has(value.source)) ||
              Object.values(value).some((inner) => readsClosed(inner, closed)));
