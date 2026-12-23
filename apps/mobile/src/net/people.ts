import type {
    DeactivationImpact,
    PasswordLink,
    PersonStatus,
    RosterPerson,
    SentSignInLink,
    SignInLinkVia,
} from '@socio/shared/auth';
import { deviceListSchema, type DeviceSummary } from '@socio/shared/device-sign-in';
import type { Role } from '@socio/shared/types';

import { readAnswer } from '../sync/outbox-answers';

import type { AuthedFetch } from './authed-fetch';
import { AbortedError } from './errors';

// A workspace admin's People (the web's Settings → People: PeopleList.tsx, InviteDialog.tsx,
// DeactivateDialog.tsx, PersonPage.route.tsx and DevicesCard.tsx with an account), under Node,
// against src/server/auth/better-auth.ts, every route behind `requireAdmin`:
// - `GET /api/accounts/roster`: everyone who signs in, with status, invite and sessions.
// - `POST /api/accounts` `{ name, email, role }`: an invite; the answer's `link` is a password link.
// - `POST /api/accounts/:id/password-link` `{}`: a new password link (an expired invite's resend).
// - `POST /api/accounts/:id/sign-in-link` `{}`: a sign-in link sent to the person; the admin never sees it.
// - `DELETE /api/accounts/:id/sessions`: signs them out everywhere, their app devices included.
// - `GET /api/accounts/:id/devices`, `DELETE …/devices/:deviceId` (`?erase=1`): their app devices.
// - `GET /api/accounts/:id/deactivation-impact`: what deactivating would end; changes nothing.
// - `POST /api/accounts/:id/deactivate` `{}` and `…/reactivate` `{}`.
// Each write goes once and is never queued or retried. None rejects but with an AbortedError; a
// refusal is told by status and code, never the server's text. No React Native.

export const ROSTER_PATH = '/api/accounts/roster';
export const ACCOUNTS_PATH = '/api/accounts';

const account = (id: string, rest = '') => `${ACCOUNTS_PATH}/${encodeURIComponent(id)}${rest}`;

/** What an admin does to a person, as the server takes it. */
export type PeopleWrite =
    | { readonly kind: 'invite'; readonly name: string; readonly email: string; readonly role: Role }
    | { readonly kind: 'password-link'; readonly id: string }
    | { readonly kind: 'sign-in-link'; readonly id: string }
    | { readonly kind: 'sign-out'; readonly id: string }
    | { readonly kind: 'deactivate'; readonly id: string }
    | { readonly kind: 'reactivate'; readonly id: string }
    | { readonly kind: 'end-device'; readonly id: string; readonly deviceId: string; readonly erase: boolean };

/** The request a write is: its path, method and body. */
export function writeRequest(write: PeopleWrite): {
    readonly path: string;
    readonly method: 'POST' | 'DELETE';
    readonly json?: unknown;
} {
    switch (write.kind) {
        case 'invite':
            return {
                path: ACCOUNTS_PATH,
                method: 'POST',
                json: { name: write.name.trim(), email: write.email.trim(), role: write.role },
            };
        case 'password-link':
            return { path: account(write.id, '/password-link'), method: 'POST', json: {} };
        case 'sign-in-link':
            return { path: account(write.id, '/sign-in-link'), method: 'POST', json: {} };
        case 'sign-out':
            return { path: account(write.id, '/sessions'), method: 'DELETE' };
        case 'deactivate':
            return { path: account(write.id, '/deactivate'), method: 'POST', json: {} };
        case 'reactivate':
            return { path: account(write.id, '/reactivate'), method: 'POST', json: {} };
        case 'end-device':
            return {
                path: account(
                    write.id,
                    `/devices/${encodeURIComponent(write.deviceId)}${write.erase ? '?erase=1' : ''}`,
                ),
                method: 'DELETE',
            };
    }
}

/** What a write came to. */
export type WriteResult =
    /** Taken; `body` is the server's JSON (the invite's link, the listed account). */
    | { readonly outcome: 'done'; readonly body: unknown }
    /** It went and no answer came, or the server failed: it may have landed. */
    | { readonly outcome: 'no-answer' }
    /** Refused, by status and the answer's code. */
    | { readonly outcome: 'refused'; readonly status: number; readonly code: string | null };

const rethrowAbort = (error: unknown) => {
    if (error instanceof AbortedError) {
        throw error;
    }
};

/** Sends `write` once. */
export async function sendWrite(request: AuthedFetch, write: PeopleWrite, signal?: AbortSignal): Promise<WriteResult> {
    const { path, method, json } = writeRequest(write);
    try {
        const response = await request(path, json === undefined ? { method, signal } : { method, json, signal });
        const answer = await readAnswer(response, signal);
        if (answer.status >= 200 && answer.status < 300) {
            return { outcome: 'done', body: answer.body };
        }
        if (answer.status >= 500) {
            return { outcome: 'no-answer' };
        }
        return { outcome: 'refused', status: answer.status, code: answer.code };
    } catch (error) {
        rethrowAbort(error);
        return { outcome: 'no-answer' };
    }
}

/** A read's outcome: the value, or the status that refused it (null: no answer). */
export type Read<T> =
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly status: number | null; readonly code: string | null };

async function read<T>(
    request: AuthedFetch,
    path: string,
    parse: (body: unknown) => T | null,
    signal?: AbortSignal,
): Promise<Read<T>> {
    try {
        const answer = await readAnswer(await request(path, { signal }), signal);
        if (answer.status !== 200) {
            return { ok: false, status: answer.status, code: answer.code };
        }
        const value = parse(answer.body);
        return value === null ? { ok: false, status: answer.status, code: null } : { ok: true, value };
    } catch (error) {
        rethrowAbort(error);
        return { ok: false, status: null, code: null };
    }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

const STATUSES: readonly PersonStatus[] = ['invited', 'active', 'deactivated'];
const VIAS: readonly SignInLinkVia[] = ['email', 'telegram'];

/**
 * One roster person, or null when it lacks what the screens need (an id, a name, a status). The
 * fields the phone doesn't use keep the server's values as they came.
 */
export function parsePerson(value: unknown): RosterPerson | null {
    if (!isObject(value)) {
        return null;
    }
    const id = text(value.id);
    const name = text(value.name);
    const status = STATUSES.find((entry) => entry === value.status);
    if (id === null || id === '' || name === null || status === undefined) {
        return null;
    }
    const invite = isObject(value.invite)
        ? { expiresAt: text(value.invite.expiresAt) ?? '', expired: value.invite.expired === true }
        : null;
    return {
        ...(value as unknown as RosterPerson),
        id,
        userId: text(value.userId) ?? '',
        name,
        email: text(value.email) ?? '',
        role: value.role === 'admin' ? 'admin' : 'member',
        status,
        deactivated: value.deactivated === true || status === 'deactivated',
        owner: value.owner === true,
        signInLinkVia: VIAS.find((via) => via === value.signInLinkVia) ?? null,
        lastActiveAt: text(value.lastActiveAt),
        sessions: count(value.sessions),
        invite,
    };
}

/** `GET /api/accounts/roster`'s people; one this build can't read is left out. */
export function parseRoster(body: unknown): readonly RosterPerson[] | null {
    if (!isObject(body) || !Array.isArray(body.people)) {
        return null;
    }
    return body.people.map(parsePerson).filter((person): person is RosterPerson => person !== null);
}

export const readRoster = (request: AuthedFetch, signal?: AbortSignal) =>
    read(request, ROSTER_PATH, parseRoster, signal);

/** A person's app devices (`GET /api/accounts/:id/devices`, the web's DevicesCard with an account). */
export const readPersonDevices = (request: AuthedFetch, id: string, signal?: AbortSignal) =>
    read<readonly DeviceSummary[]>(
        request,
        account(id, '/devices'),
        (body) => {
            const parsed = deviceListSchema.safeParse(body);
            return parsed.success ? parsed.data.devices : null;
        },
        signal,
    );

/** What the deactivate question shows: the impact's counts, its refusal and the keys that stop. */
export function parseImpact(body: unknown): DeactivationImpact | null {
    if (!isObject(body) || typeof body.sessions !== 'number') {
        return null;
    }
    const rooms = isObject(body.rooms) ? body.rooms : {};
    const keys = Array.isArray(body.keys) ? body.keys.filter(isObject) : [];
    const owned = isObject(body.owned) ? body.owned : { apps: body.appsOwned };
    return {
        accountId: text(body.accountId) ?? '',
        name: text(body.name) ?? '',
        refusal: text(body.refusal),
        deactivated: body.deactivated === true,
        sessions: count(body.sessions),
        keys: keys.map((key) => ({
            keyId: text(key.keyId) ?? '',
            name: text(key.name) ?? '',
            hint: text(key.hint) ?? '',
            accountId: text(key.accountId) ?? '',
            account: text(key.account) ?? '',
            lastUsedAt: typeof key.lastUsedAt === 'number' ? key.lastUsedAt : null,
            expiresAt: count(key.expiresAt),
            lastLiveKey: key.lastLiveKey === true,
        })),
        connectedAgents: count(body.connectedAgents),
        socioGrants: count(body.socioGrants),
        appSessions: count(body.appSessions),
        pluginAccess: count(body.pluginAccess),
        scheduledTasks: count(body.scheduledTasks),
        jobRuns: count(body.jobRuns),
        subscriptionConnections: count(body.subscriptionConnections),
        mcpConnections: count(body.mcpConnections),
        rooms: { handedOver: count(rooms.handedOver), archived: count(rooms.archived) },
        appsOwned: count(body.appsOwned),
        owned: Object.fromEntries(
            Object.entries(owned).filter((entry): entry is [string, number] => count(entry[1]) > 0),
        ) as DeactivationImpact['owned'],
    };
}

export const readImpact = (request: AuthedFetch, id: string, signal?: AbortSignal) =>
    read(request, account(id, '/deactivation-impact'), parseImpact, signal);

/** A password link from an answer (the invite's `link`, or the password-link route's body), or null. */
export function parsePasswordLink(body: unknown): PasswordLink | null {
    if (!isObject(body)) {
        return null;
    }
    const url = text(body.url);
    const expiresAt = text(body.expiresAt);
    return url === null || expiresAt === null ? null : { url, expiresAt, emailed: body.emailed === true };
}

/** The invite's answer: its password link when it made one. */
export const inviteLink = (body: unknown): PasswordLink | null =>
    isObject(body) ? parsePasswordLink(body.link) : null;

/** The sign-in link route's answer: which way it went. */
export function parseSentLink(body: unknown): SentSignInLink | null {
    if (!isObject(body)) {
        return null;
    }
    const via = VIAS.find((entry) => entry === body.via);
    return via === undefined ? null : { via, expiresAt: text(body.expiresAt) ?? '' };
}
