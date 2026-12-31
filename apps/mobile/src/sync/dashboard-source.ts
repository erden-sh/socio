import {
    DASHBOARD_DATED_LEVELS,
    DASHBOARD_ROUTE_CODES,
    type DashboardAudience,
    type DashboardDetailBody,
    type DashboardDetailResponse,
    type DashboardListResponse,
    type DashboardResponse,
    type DashboardRouteCode,
    type DashboardRunBody,
    type DashboardRunResponse,
    type DashboardStateBody,
} from '@socio/shared/dashboards/api';
import { DASHBOARDS_SCHEMA } from '@socio/shared/dashboards/definition';
import type { DashboardCheckResult } from '@socio/shared/dashboards/evaluate';
import type { DashboardExplainBody, DashboardExplainResponse } from '@socio/shared/dashboards/explain';
import { PEOPLE_LOOKUP_PATH, peopleLookup } from '@socio/shared/dataset-views/contract';
import { DATASET_VIEWS_SCHEMA } from '@socio/shared/dataset-views/schema';

import type { AuthedFetch } from '../net/authed-fetch';
import { readJson } from '../net/read-body';

import { HttpError, httpError } from './errors';

// The dashboards routes (CB-452) as the phone reads them: the list, one
// dashboard with its ETag, a run, a row's detail and the person's state, and
// the actions on one: publish, return to draft, unshare, share, with who sees it.
// The phone never creates or edits one. A refused
// request is a `DashboardSourceError` worded by its status and `code` alone,
// never the server's text: the code is one of shared's `DASHBOARD_ROUTE_CODES`
// or none; a 404 with no code of the dashboards' (an older server, the API's
// own `api.not_found`) counts as `flags.unavailable`, a server that doesn't
// serve dashboards. No answer at all is `offline`.
// No React Native: tests/sync runs it under Node.

/** What the phone does to a dashboard, named as its route is. */
export type DashboardAction = 'publish' | 'draft' | 'unshare' | 'share';

/** Who would see it: in a Space it could be shared to, or once a draft is published. */
export type DashboardAudienceAs = { readonly space: string } | 'published';

/** The routes, under the workspace's origin. */
export const DASHBOARD_PATHS = {
    list: '/api/dashboards',
    one: (id: string) => `/api/dashboards/${encodeURIComponent(id)}`,
    /** This app says which day a balance's past figure is from, so it gets those of any day. */
    run: (id: string) => `/api/dashboards/${encodeURIComponent(id)}/run?${DASHBOARD_DATED_LEVELS}`,
    detail: (id: string) => `/api/dashboards/${encodeURIComponent(id)}/detail?${DASHBOARD_DATED_LEVELS}`,
    explain: (id: string) => `/api/dashboards/${encodeURIComponent(id)}/explain?${DASHBOARD_DATED_LEVELS}`,
    /** `version`: the dashboard's that the open rows are of, for the server not to keep them for another table. */
    state: (id: string, version: number) => `/api/dashboards/${encodeURIComponent(id)}/state?version=${version}`,
    audience: (id: string, as?: DashboardAudienceAs) =>
        `/api/dashboards/${encodeURIComponent(id)}/audience${
            as === undefined ? '' : as === 'published' ? '?as=published' : `?space=${encodeURIComponent(as.space)}`
        }`,
    act: (id: string, action: DashboardAction) => `/api/dashboards/${encodeURIComponent(id)}/${action}`,
} as const;

/** Whether a code is one of shared's route codes. */
export const isRouteCode = (code: unknown): code is DashboardRouteCode =>
    typeof code === 'string' && (Object.values(DASHBOARD_ROUTE_CODES) as string[]).includes(code);

/**
 * Why a request failed: `refused` with the server's route code (a 404 the routes didn't code is
 * `flags.unavailable`), `offline` with no answer, `failed` for any other answer (a 5xx, a 429, a
 * body that isn't the route's).
 */
export type DashboardSourceErrorKind = 'refused' | 'offline' | 'failed';

export class DashboardSourceError extends Error {
    override name = 'DashboardSourceError';
    constructor(
        readonly kind: DashboardSourceErrorKind,
        message: string,
        readonly status: number | null = null,
        /** The route code, for `refused`. */
        readonly code: DashboardRouteCode | null = null,
        /** With `dashboards.checks_failing`: the checks that must pass first. */
        readonly checks: readonly DashboardCheckResult[] = [],
        /** A publish refused until the person looked at what goes live with it, which only the web shows. */
        readonly reviewFirst: boolean = false,
    ) {
        super(message);
    }
}

/** The checks a `dashboards.checks_failing` body lists; any that isn't one is left out. */
function failingChecks(payload: unknown): DashboardCheckResult[] {
    const checks = isObject(payload) && Array.isArray(payload.checks) ? (payload.checks as unknown[]) : [];
    return checks.filter(
        (check): check is DashboardCheckResult =>
            isObject(check) &&
            typeof check.name === 'string' &&
            typeof check.label === 'string' &&
            typeof check.status === 'string',
    );
}

/** A refused answer as the phone words it: its route code; an uncoded 404 is a server without dashboards. */
export function sourceErrorOf(error: HttpError): DashboardSourceError {
    const { status } = error;
    if (isRouteCode(error.code)) {
        return new DashboardSourceError(
            'refused',
            error.message,
            status,
            error.code,
            failingChecks(error.payload),
            isObject(error.payload) && error.payload.reviewFirst === true,
        );
    }
    if (status === 404) {
        return new DashboardSourceError('refused', error.message, status, DASHBOARD_ROUTE_CODES.flagsUnavailable);
    }
    return new DashboardSourceError('failed', error.message, status);
}

/** Whether a read that failed so may be answered later as it is: no answer, or a server that is down (5xx). */
export const unanswered = (error: DashboardSourceError | null): boolean =>
    error !== null && (error.kind === 'offline' || (error.kind === 'failed' && (error.status ?? 0) >= 500));

async function failure(error: unknown): Promise<never> {
    if (error instanceof DashboardSourceError) {
        throw error;
    }
    if (error instanceof HttpError) {
        throw sourceErrorOf(error);
    }
    throw new DashboardSourceError('offline', error instanceof Error ? error.message : String(error));
}

/** An answer that isn't the route's shape: a failure, never drawn. */
const unreadable = (path: string) => new DashboardSourceError('failed', `${path} answered something else.`);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

function checkList(path: string, body: unknown): DashboardListResponse {
    if (!isObject(body) || body.schema !== DASHBOARDS_SCHEMA || !Array.isArray(body.dashboards)) {
        throw unreadable(path);
    }
    return body as unknown as DashboardListResponse;
}

function checkOne(path: string, body: unknown): DashboardResponse {
    const dashboard = isObject(body) ? body.dashboard : null;
    if (
        !isObject(body) ||
        body.schema !== DASHBOARDS_SCHEMA ||
        !isObject(dashboard) ||
        typeof dashboard.id !== 'string' ||
        typeof dashboard.version !== 'number'
    ) {
        throw unreadable(path);
    }
    return body as unknown as DashboardResponse;
}

function checkRun(path: string, body: unknown): DashboardRunResponse {
    if (
        !isObject(body) ||
        body.schema !== DASHBOARDS_SCHEMA ||
        typeof body.version !== 'number' ||
        typeof body.at !== 'number' ||
        !isObject(body.blocks) ||
        !Array.isArray(body.checks)
    ) {
        throw unreadable(path);
    }
    return body as unknown as DashboardRunResponse;
}

function checkDetail(path: string, body: unknown): DashboardDetailResponse {
    if (!isObject(body) || typeof body.version !== 'number' || !isObject(body.answer)) {
        throw unreadable(path);
    }
    return body as unknown as DashboardDetailResponse;
}

function checkExplain(path: string, body: unknown): DashboardExplainResponse {
    if (!isObject(body) || typeof body.version !== 'number' || !isObject(body.answer)) {
        throw unreadable(path);
    }
    return body as unknown as DashboardExplainResponse;
}

/** One dashboard's read: a new copy with its ETag, or `unchanged` (a 304 to the tag sent). */
export type DashboardRead =
    | { readonly status: 'fresh'; readonly response: DashboardResponse; readonly tag: string | null }
    | { readonly status: 'unchanged' };

export interface DashboardSource {
    list(): Promise<DashboardListResponse>;
    /** One dashboard; with `tag`, its If-None-Match. */
    read(id: string, tag: string | null): Promise<DashboardRead>;
    /** Runs it; `signal` cancels the request, and with it what the server still reads for it. */
    run(id: string, body: DashboardRunBody, signal?: AbortSignal): Promise<DashboardRunResponse>;
    detail(id: string, body: DashboardDetailBody, signal?: AbortSignal): Promise<DashboardDetailResponse>;
    /** How one of its figures is worked out, read only when someone asks. */
    explain(id: string, body: DashboardExplainBody, signal?: AbortSignal): Promise<DashboardExplainResponse>;
    /** People's names by id, without those the workspace doesn't know. */
    names(ids: readonly string[]): Promise<Record<string, string>>;
    /** Saves the person's remembered parameters and open rows; resolves once the server took them. */
    saveState(id: string, body: DashboardStateBody, version: number): Promise<void>;
    /**
     * How many people see it now, for someone who may change it, or would see it (`as`). A server from
     * before `published` answers for now: its owner alone.
     */
    audience(id: string, as?: DashboardAudienceAs): Promise<DashboardAudience>;
    /**
     * Publishes it, returns it to draft, unshares it or shares it to the Space `to`; the dashboard as it is
     * after. `baseVersion` is the version the person saw (an older server's publish ignores it).
     */
    act(id: string, action: DashboardAction, baseVersion: number, to?: string): Promise<DashboardResponse>;
}

export interface LiveDashboardSourceOptions {
    readonly fetch: AuthedFetch;
    readonly signal?: AbortSignal;
}

/** The dashboards routes on the workspace. */
export function createLiveDashboardSource({ fetch, signal }: LiveDashboardSourceOptions): DashboardSource {
    async function request(path: string, init?: Parameters<AuthedFetch>[1]): Promise<unknown> {
        try {
            const response = await fetch(path, init);
            if (!response.ok) {
                throw await httpError(response, signal);
            }
            return await readJson(response, signal);
        } catch (error) {
            return failure(error);
        }
    }
    /**
     * A question about figures on the screen, as of when they were read (`at`). A server from before
     * `at` refuses a body with it as a bad request, and answers for now without it.
     */
    async function askAsOf(path: string, body: { at?: number | undefined }, canceled?: AbortSignal): Promise<unknown> {
        const post = (json: object) =>
            request(path, { method: 'POST', json, ...(canceled ? { signal: canceled } : {}) });
        try {
            return await post(body);
        } catch (error) {
            const { at, ...now } = body;
            const older = error instanceof DashboardSourceError && error.code === DASHBOARD_ROUTE_CODES.badRequest;
            if (at === undefined || !older) {
                throw error;
            }
            return post(now);
        }
    }
    return {
        list: async () => checkList(DASHBOARD_PATHS.list, await request(DASHBOARD_PATHS.list)),
        async read(id, tag) {
            const path = DASHBOARD_PATHS.one(id);
            try {
                const response = await fetch(path, tag === null ? undefined : { headers: { 'if-none-match': tag } });
                if (response.status === 304 && tag !== null) {
                    return { status: 'unchanged' };
                }
                if (!response.ok) {
                    throw await httpError(response, signal);
                }
                const body = checkOne(path, await readJson(response, signal));
                return { status: 'fresh', response: body, tag: response.headers.get('etag') };
            } catch (error) {
                return failure(error);
            }
        },
        run: async (id, body, canceled) =>
            checkRun(
                DASHBOARD_PATHS.run(id),
                await request(DASHBOARD_PATHS.run(id), {
                    method: 'POST',
                    json: body,
                    ...(canceled ? { signal: canceled } : {}),
                }),
            ),
        detail: async (id, body, canceled) =>
            checkDetail(DASHBOARD_PATHS.detail(id), await askAsOf(DASHBOARD_PATHS.detail(id), body, canceled)),
        explain: async (id, body, canceled) =>
            checkExplain(DASHBOARD_PATHS.explain(id), await askAsOf(DASHBOARD_PATHS.explain(id), body, canceled)),
        async names(ids) {
            const json = { schema: DATASET_VIEWS_SCHEMA, ids: [...ids] };
            const { users } = peopleLookup.parse(await request(PEOPLE_LOOKUP_PATH, { method: 'POST', json }));
            return Object.fromEntries(Object.entries(users).map(([id, { name }]) => [id, name]));
        },
        async saveState(id, body, version) {
            await request(DASHBOARD_PATHS.state(id, version), { method: 'PUT', json: body });
        },
        async audience(id, as) {
            const path = DASHBOARD_PATHS.audience(id, as);
            const body = await request(path);
            // `withoutData` is left out when the server can't say (`reachOf`).
            if (
                !isObject(body) ||
                typeof body.people !== 'number' ||
                (body.withoutData !== undefined && typeof body.withoutData !== 'number')
            ) {
                throw unreadable(path);
            }
            return body as unknown as DashboardAudience;
        },
        async act(id, action, baseVersion, to) {
            const path = DASHBOARD_PATHS.act(id, action);
            return checkOne(
                path,
                await request(path, {
                    method: 'POST',
                    json: to === undefined ? { baseVersion } : { baseVersion, spaceId: to },
                }),
            );
        },
    };
}
