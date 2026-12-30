/**
 * A dashboard's parameter values (CB-452): which ones a viewer's
 * request, remembered state or link may set, and how a link carries
 * them. A value a parameter doesn't take is ignored, never an error, so
 * a stale link or remembered choice opens on the default.
 */
import { z } from 'zod';

import {
    isCalendarDate,
    NAMED_WINDOWS,
    queryWindow,
    RELATIVE_UNITS,
    type QueryWindow,
    SAVED_WINDOWS,
    type NamedWindow,
} from '../dataset-query/spec.js';

import {
    choiceValue,
    dashboardName,
    dateRange,
    DASHBOARD_LIMITS,
    type DashboardDefinition,
    type DashboardParam,
} from './definition.js';
import { defaultParams, type ParamValue, type ParamValues } from './resolve.js';

/** A value as a request sends it; checked against its parameter by `acceptParam`. */
export const paramValue = z.union([choiceValue, queryWindow, dateRange]);
export const paramValues = z
    .record(dashboardName, paramValue)
    .refine((p) => Object.keys(p).length <= DASHBOARD_LIMITS.parameters, 'Too many parameters.');

/**
 * A parameter's value in `values`, read as an own property only: a
 * parameter may be named `constructor` or `__proto__`, which an ordinary
 * object would otherwise answer from its prototype.
 */
const own = <T>(values: Readonly<Record<string, T>>, name: string): T | undefined =>
    Object.hasOwn(values, name) ? values[name] : undefined;

/** Sets `name` as an own property, even `__proto__`, whose plain assignment sets the prototype instead. */
function setOwn<T>(values: Record<string, T>, name: string, value: NoInfer<T>) {
    Object.defineProperty(values, name, { value, enumerable: true, writable: true, configurable: true });
}

const sameWindow = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A window, with a `between` of real dates in order. */
function readWindow(value: unknown): QueryWindow | undefined {
    const parsed = queryWindow.safeParse(value);
    if (!parsed.success) {
        return undefined;
    }
    const w = parsed.data;
    if (typeof w === 'object' && 'between' in w) {
        const [from, to] = w.between;
        return isCalendarDate(from) && isCalendarDate(to) && from <= to ? w : undefined;
    }
    return w;
}

/** `value` if `param` takes it, else undefined. */
export function acceptParam(param: DashboardParam, value: unknown): ParamValue | undefined {
    switch (param.kind) {
        case 'choice':
            return typeof value === 'string' && param.choices.some((c) => c.value === value) ? value : undefined;
        case 'window': {
            const window = readWindow(value);
            return window !== undefined && (!param.choices || param.choices.some((c) => sameWindow(c, window)))
                ? window
                : undefined;
        }
        case 'date_range': {
            const parsed = dateRange.safeParse(value);
            return parsed.success && parsed.data[0] <= parsed.data[1] ? parsed.data : undefined;
        }
    }
}

/**
 * The values a dashboard runs with: each parameter's default, then each
 * layer in order (remembered state, then the link, then the request),
 * keeping only values the parameter takes.
 */
export function resolveParams(
    def: Pick<DashboardDefinition, 'parameters'>,
    ...layers: Array<Readonly<Record<string, unknown>> | null | undefined>
): ParamValues {
    const values = defaultParams(def);
    for (const param of def.parameters ?? []) {
        for (const layer of layers) {
            if (layer && Object.hasOwn(layer, param.name)) {
                const value = acceptParam(param, layer[param.name]);
                if (value !== undefined) {
                    setOwn(values, param.name, value);
                }
            }
        }
    }
    return values;
}

/** The named windows a window setting offers: its own choices, or those a dashboard is saved with and the one in use. */
export const offeredWindows = (
    param: Extract<DashboardParam, { kind: 'window' }>,
    value: ParamValue | undefined,
): readonly NamedWindow[] =>
    param.choices ??
    NAMED_WINDOWS.filter((name) => name === value || (SAVED_WINDOWS as readonly NamedWindow[]).includes(name));

/** A link's query key for a parameter. */
export const paramQueryKey = (name: string) => `param.${name}`;

/** A window as a link writes it: `ytd`, `last_3_month`, `2026-01-01..2026-03-31`. */
export function encodeWindow(window: QueryWindow): string {
    if (typeof window === 'string') {
        return window;
    }
    if ('last_n' in window) {
        return `last_${window.last_n.count}_${window.last_n.unit}`;
    }
    return `${window.between[0]}..${window.between[1]}`;
}

export function decodeWindow(text: string): QueryWindow | undefined {
    if ((NAMED_WINDOWS as readonly string[]).includes(text)) {
        return text as QueryWindow;
    }
    const last = /^last_(\d{1,4})_([a-z]+)$/.exec(text);
    if (last && (RELATIVE_UNITS as readonly string[]).includes(last[2]!)) {
        return readWindow({ last_n: { count: Number(last[1]), unit: last[2] } });
    }
    const between = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(text);
    if (between) {
        return readWindow({ between: [between[1], between[2]] });
    }
    return undefined;
}

/** The link's query for the parameters remembered in the link (`remember: "url"`) that aren't at their default. */
export function paramsToQuery(
    def: Pick<DashboardDefinition, 'parameters'>,
    values: ParamValues,
): Record<string, string> {
    const query: Record<string, string> = {};
    for (const param of def.parameters ?? []) {
        const value = own(values, param.name);
        if (param.remember !== 'url' || value === undefined || sameWindow(value, param.default)) {
            continue;
        }
        setOwn(
            query,
            paramQueryKey(param.name),
            param.kind === 'choice'
                ? String(value)
                : param.kind === 'window'
                  ? encodeWindow(value as QueryWindow)
                  : (value as [string, string]).join('..'),
        );
    }
    return query;
}

/** The values a link carries, for `resolveParams`: link parameters only, unreadable ones left out. */
export function paramsFromQuery(
    def: Pick<DashboardDefinition, 'parameters'>,
    query: Readonly<Record<string, string | undefined>>,
): Record<string, ParamValue> {
    const out: Record<string, ParamValue> = {};
    for (const param of def.parameters ?? []) {
        const key = paramQueryKey(param.name);
        const text = Object.hasOwn(query, key) ? query[key] : undefined;
        if (param.remember !== 'url' || text === undefined) {
            continue;
        }
        const raw = param.kind === 'choice' ? text : param.kind === 'window' ? decodeWindow(text) : text.split('..');
        const value = acceptParam(param, raw);
        if (value !== undefined) {
            setOwn(out, param.name, value);
        }
    }
    return out;
}

/** The values kept for the person (`remember: "person"`, the default), for `dashboard_state`. */
export function rememberedParams(def: Pick<DashboardDefinition, 'parameters'>, values: ParamValues): ParamValues {
    return Object.fromEntries(
        (def.parameters ?? [])
            .filter((p) => (p.remember ?? 'person') === 'person' && own(values, p.name) !== undefined)
            .map((p) => [p.name, own(values, p.name)!]),
    );
}
