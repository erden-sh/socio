import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { RUNTIME_HEADER_SIG } from '@socio/shared/apps/apps-runtime-types';
import { PLUGIN_ID } from '@socio/shared/plugins/plugin-service';

import type { EgressTenant } from '../egress/proxy.js';

/**
 * Keys derived from the runtime's one shared secret (`APPS_RUNTIME_TOKEN`):
 * what the app sends the ingress, and each app's egress credentials. The
 * apps never see the secret, so they can't make either.
 */
const mac = (secret: string, purpose: string, value = '') =>
    createHmac('sha256', secret).update(`company-brain-apps\u0000${purpose}\u0000${value}`).digest('base64url');

/** What the app's proxy sends the ingress with every request. */
export const ingressKey = (secret: string) => mac(secret, 'ingress');

/**
 * What the ingress sends a plugin task. The task rejects every path but its
 * healthcheck without this, so a neighbor on the apps network cannot call
 * the task directly. Any replica can check it: it is a MAC, not a session.
 */
export const pluginProof = (secret: string, id: string) => mac(secret, 'plugin', id);

/**
 * A plugin service's actor-envelope key (CB-232), base64url:
 * what the apps proxy signs `x-cb-actor` with for `plugin:<id>`, and what
 * the runtime puts in that plugin's tasks as `CB_ACTOR_KEY`. From the
 * runtime's secret, like the proof, since the runtime (not Socio) creates
 * the service; it rotates with `APPS_RUNTIME_TOKEN`.
 */
export const pluginActorKey = (secret: string, id: string) => mac(secret, 'plugin-envelope', id);

/**
 * Identity headers an older apps proxy sends unsigned (CB-232). The
 * ingress keeps passing these on without a signature to mini apps, so
 * human sessions through a release before CB-232 keep working during a
 * deploy's overlap; every other `x-cb-*` header (the envelope, `x-cb-obo`)
 * needs one. A later release can require it for these too. Plugins never
 * get them unsigned: the proxy signs every header it sends one.
 */
export const LEGACY_IDENTITY_HEADERS: ReadonlySet<string> = new Set([
    'x-cb-user',
    'x-cb-access',
    'x-cb-person',
    'x-cb-time-zone',
    'x-cb-parent-origin',
]);

const IDENTITY = /^x-cb-(?!runtime-)[a-z0-9-]{1,40}$/;
const SIGNATURE = /^v1\.([a-z0-9,-]{0,800})\.([A-Za-z0-9_-]{43})$/;

/** The `x-cb-*` names of a header set that are identity (not runtime) headers. */
export const identityNames = (headers: Record<string, unknown>) =>
    Object.keys(headers)
        .map((name) => name.toLowerCase())
        .filter((name) => IDENTITY.test(name))
        .sort();

const identityText = (
    appId: string,
    method: string,
    target: string,
    names: readonly string[],
    value: (name: string) => string,
) => [appId, method.toUpperCase(), target, ...names.map((name) => `${name}:${value(name)}`)].join('\n');

/**
 * `x-cb-runtime-sig` (CB-232): the apps proxy's MAC, under a key
 * from the runtime's secret, over the app, the request line and every
 * identity header it adds, by name and value: `v1.<names>.<mac>`.
 */
export function identitySignature(
    secret: string,
    appId: string,
    method: string,
    target: string,
    headers: Record<string, string>,
) {
    const lower = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
    const names = identityNames(lower);
    return `v1.${names.join(',')}.${mac(
        secret,
        'identity',
        identityText(appId, method, target, names, (name) => lower[name]),
    )}`;
}

/**
 * The identity headers a signature covers, when it is valid for this app
 * and request line and every header it names is present with the signed
 * value; undefined otherwise.
 */
export function verifyIdentitySignature(
    secret: string,
    appId: string,
    method: string,
    target: string,
    headers: Record<string, string | undefined>,
    signature: string | undefined,
): Set<string> | undefined {
    const match = SIGNATURE.exec(signature ?? '');
    if (!match) {
        return undefined;
    }
    const names = match[1] ? match[1].split(',') : [];
    if (
        names.some((name) => !IDENTITY.test(name) || typeof headers[name] !== 'string') ||
        new Set(names).size !== names.length
    ) {
        return undefined;
    }
    const expected = mac(
        secret,
        'identity',
        identityText(appId, method, target, names, (name) => headers[name]!),
    );
    return sameSecret(match[2], expected) ? new Set(names) : undefined;
}

export function sameSecret(supplied: string | undefined, expected: string) {
    const a = Buffer.from(supplied ?? '');
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * One app's egress credentials: the user name carries its app id and its
 * allowlist, the password is a MAC over both, so the shared egress proxy
 * needs no state and an app can't widen its own list.
 */
export function egressUser(secret: string, appId: string, allow: string[]) {
    const user = `${appId}.${Buffer.from(allow.join(',')).toString('base64url')}`;
    return { user, password: mac(secret, 'egress', user) };
}

/** `http://<user>:<password>@proxy:3128` for one app. */
export function egressProxyUrl(proxy: string, secret: string, appId: string, allow: string[]) {
    const url = new URL(proxy);
    const { user, password } = egressUser(secret, appId, allow);
    url.username = user;
    url.password = password;
    return url.toString().replace(/\/$/, '');
}

/**
 * Whether a tenant's allow list (as its credentials carry it) is the
 * current one: undefined for a tenant with no current list to compare
 * (a mini app).
 */
export type EgressCurrent = (label: string, list: string) => boolean | undefined;

/**
 * The egress proxy's side: the tenant a CONNECT's credentials name. With
 * `current`, credentials that verify and name a list that is no longer the
 * tenant's current one give a `superseded` tenant, which reaches nothing.
 */
export function egressTenant(
    secret: string,
    current?: EgressCurrent,
): (request: IncomingMessage) => EgressTenant | undefined {
    return (request) => {
        const header = request.headers['proxy-authorization'];
        const match = /^Basic\s+([A-Za-z0-9+/=]+)$/.exec(String(header ?? '').trim());
        if (!match) {
            return undefined;
        }
        const decoded = Buffer.from(match[1], 'base64').toString('utf8');
        const colon = decoded.indexOf(':');
        if (colon < 1) {
            return undefined;
        }
        const user = decoded.slice(0, colon);
        const password = decoded.slice(colon + 1);
        if (!sameSecret(password, mac(secret, 'egress', user))) {
            return undefined;
        }
        const dot = user.indexOf('.');
        if (dot < 1) {
            return undefined;
        }
        const label = user.slice(0, dot);
        const list = Buffer.from(user.slice(dot + 1), 'base64url').toString('utf8');
        if (current?.(label, list) === false) {
            return { label, allow: new Set(), superseded: true };
        }
        return {
            label,
            allow: new Set(list ? list.split(',') : []),
        };
    };
}

/** Where the runtime tells the egress proxy a plugin's current allow list (CB-443). */
export const EGRESS_CURRENT_PATH = '/v1/plugin-egress';
/**
 * Above any list the proxy can use: a credential's user name carries the
 * list in one request header, which Node caps at 16 KB with the rest.
 */
const EGRESS_CURRENT_MAX_BYTES = 262_144;
/** An allow list's entry as the credentials carry it: no comma (the separator), no space. */
const EGRESS_ENTRY = /^[^\s,]{1,300}$/;

/**
 * What the runtime tells the egress proxy about one plugin (CB-443): the
 * allow list its Docker service runs with, or `null` when it has none to
 * use (closed: before a write that drops a host, and on removal). `service`
 * and `version` are the Docker service's id and version (`Version.Index`)
 * the list was read from, which order the announcements about one service
 * without any clock: the proxy refuses one older than what it holds.
 */
export interface EgressState {
    id: string;
    service: string;
    version: number;
    allow: readonly string[] | null;
}

/**
 * The body the runtime posts to `EGRESS_CURRENT_PATH`, and its MAC under
 * the runtime's secret for `x-cb-runtime-sig`. A plugin never has the
 * secret, so it can't make one that names an earlier list.
 */
export function egressAnnouncement(secret: string, state: EgressState) {
    const body = JSON.stringify({
        id: state.id,
        service: state.service,
        version: state.version,
        allow: state.allow,
    });
    return { body, signature: mac(secret, 'egress-current', body) };
}

/** Tells the egress proxy a plugin's egress state; rejects when it didn't take it. */
export type EgressAnnouncer = (state: EgressState) => Promise<void>;

/** The runtime's side: posts each announcement to the egress proxy (`http://host:port`). */
export function egressAnnouncer(proxy: string, secret: string, timeoutMs = 3000): EgressAnnouncer {
    return async (state) => {
        const { body, signature } = egressAnnouncement(secret, state);
        const response = await fetch(`${proxy.replace(/\/$/, '')}${EGRESS_CURRENT_PATH}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', [RUNTIME_HEADER_SIG]: signature },
            body,
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) {
            throw new Error(`the egress proxy answered ${response.status}`);
        }
    };
}

/** The allow list a proxy URL's credentials carry (a service's `HTTPS_PROXY`), for plugin `id`. */
export function egressAllowOf(proxyUrl: string, id: string): string[] | undefined {
    try {
        const user = decodeURIComponent(new URL(proxyUrl).username);
        const dot = user.indexOf('.');
        if (dot < 1 || user.slice(0, dot) !== id) {
            return undefined;
        }
        const list = Buffer.from(user.slice(dot + 1), 'base64url').toString('utf8');
        return list ? list.split(',') : [];
    } catch {
        return undefined;
    }
}

/**
 * The allow list a service's environment gives plugin `id`: the one in its
 * `HTTPS_PROXY`, which only the runtime writes (a plugin's own env may not
 * name it), or undefined when there is none for `id`.
 */
export function egressAllowOfEnv(env: readonly unknown[] | undefined, id: string): string[] | undefined {
    const line = env?.findLast((item) => typeof item === 'string' && item.startsWith('HTTPS_PROXY='));
    return typeof line === 'string' ? egressAllowOf(line.slice('HTTPS_PROXY='.length), id) : undefined;
}

/**
 * The egress proxy's check that a plugin's credentials are for its current
 * allow list (CB-443). Credentials are a MAC over the plugin's id and one
 * allow list, so by themselves they stay valid after the list changes: a
 * plugin that saved its `HTTPS_PROXY` kept every host it ever had. So the
 * proxy holds each plugin's current list, which the runtime announces
 * (`EgressState`) after every provision and at every network repair
 * (Socio's minute tick), read from the Docker service; credentials for any
 * other list are `superseded`.
 *
 * The lists live in memory. A plugin the proxy hasn't been told about (the
 * proxy just started) is refused until the next repair names its list:
 * closed, never open. Plugin ids never contain `--` and a mini app's id
 * always does (`<slug>--<dot slug>`), so a tenant whose label is a plugin
 * id is held to this and mini apps are as before.
 *
 * An announcement about the service the proxy already holds, read at an
 * older version of it, is refused (`409`): it arrived late. The same
 * version replaces what is held (the same service spec, so the same list,
 * or the runtime closing or reopening it), and so does another service (the
 * plugin was installed again).
 */
export function pluginEgress(secret: string) {
    const lists = new Map<string, { list: string | null; service: string; version: number }>();
    const current: EgressCurrent = (label, list) =>
        PLUGIN_ID.test(label) ? lists.get(label)?.list === list : undefined;
    /** 204 taken, 400 not a plugin's state, 401 not the runtime's, 409 older than what is held. */
    const accept = (body: string, signature: string | undefined): 204 | 400 | 401 | 409 => {
        if (!sameSecret(signature, mac(secret, 'egress-current', body))) {
            return 401;
        }
        let parsed: { id?: unknown; service?: unknown; version?: unknown; allow?: unknown } | null;
        try {
            parsed = JSON.parse(body) as typeof parsed;
        } catch {
            return 400;
        }
        const { id, service, version, allow } = parsed ?? {};
        if (
            typeof id !== 'string' ||
            !PLUGIN_ID.test(id) ||
            typeof service !== 'string' ||
            typeof version !== 'number' ||
            !Number.isSafeInteger(version) ||
            !(
                allow === null ||
                (Array.isArray(allow) && allow.every((entry) => typeof entry === 'string' && EGRESS_ENTRY.test(entry)))
            )
        ) {
            return 400;
        }
        const held = lists.get(id);
        if (held && held.service === service && version < held.version) {
            return 409;
        }
        lists.set(id, { list: allow === null ? null : allow.join(','), service, version });
        return 204;
    };
    const control = (request: IncomingMessage, response: ServerResponse) => {
        if (request.url !== EGRESS_CURRENT_PATH) {
            return false;
        }
        const answer = (status: number, headers: Record<string, string> = {}) => {
            if (!response.headersSent) {
                response.writeHead(status, { Connection: 'close', ...headers }).end();
            }
        };
        if (request.method !== 'POST') {
            answer(405, { Allow: 'POST' });
            return true;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        request.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > EGRESS_CURRENT_MAX_BYTES) {
                answer(413);
                request.destroy();
                return;
            }
            chunks.push(chunk);
        });
        request.on('error', () => answer(400));
        request.on('end', () => {
            const signature = request.headers[RUNTIME_HEADER_SIG];
            answer(
                accept(Buffer.concat(chunks).toString('utf8'), typeof signature === 'string' ? signature : undefined),
            );
        });
        return true;
    };
    return { tenant: egressTenant(secret, current), control, accept, current };
}
