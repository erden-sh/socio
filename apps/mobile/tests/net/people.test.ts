import { describe, expect, it } from 'vitest';

import type { AuthedFetch, AuthedRequestInit } from '../../src/net/authed-fetch';
import { AbortedError } from '../../src/net/errors';
import {
    inviteLink,
    parseImpact,
    parsePerson,
    parseRoster,
    parseSentLink,
    readPersonDevices,
    readRoster,
    sendWrite,
    writeRequest,
} from '../../src/net/people';

// An admin's People requests (src/net/people.ts): each route as the web sends it, the roster and
// the impact read defensively, refusals by status and code, no answer as `no-answer`.

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function fake(answer: (path: string, init?: AuthedRequestInit) => Response | Promise<Response>) {
    const calls: { path: string; method: string; json: unknown }[] = [];
    const fetch: AuthedFetch = async (path, init) => {
        calls.push({ path, method: init?.method ?? 'GET', json: init?.json });
        return answer(path, init);
    };
    return { fetch, calls };
}

const ada = {
    id: 'acc-ada',
    userId: 'ada',
    name: 'Ada Admin',
    email: 'ada@example.com',
    emailVerified: true,
    role: 'admin',
    adminByRule: false,
    password: true,
    passkeys: 0,
    providers: [],
    signInLinkVia: 'email',
    deactivated: false,
    owner: true,
    createdAt: '2026-01-02T00:00:00.000Z',
    status: 'active',
    lastActiveAt: '2026-12-22T10:00:00.000Z',
    sessions: 2,
    invite: null,
    reach: null,
};

describe('writeRequest', () => {
    it('sends each write as the web does', () => {
        expect(writeRequest({ kind: 'invite', name: ' Bob ', email: ' bob@example.com ', role: 'member' })).toEqual({
            path: '/api/accounts',
            method: 'POST',
            json: { name: 'Bob', email: 'bob@example.com', role: 'member' },
        });
        expect(writeRequest({ kind: 'password-link', id: 'a/b' })).toEqual({
            path: '/api/accounts/a%2Fb/password-link',
            method: 'POST',
            json: {},
        });
        expect(writeRequest({ kind: 'sign-in-link', id: 'x' }).path).toBe('/api/accounts/x/sign-in-link');
        expect(writeRequest({ kind: 'sign-out', id: 'x' })).toEqual({
            path: '/api/accounts/x/sessions',
            method: 'DELETE',
        });
        expect(writeRequest({ kind: 'deactivate', id: 'x' })).toEqual({
            path: '/api/accounts/x/deactivate',
            method: 'POST',
            json: {},
        });
        expect(writeRequest({ kind: 'reactivate', id: 'x' }).path).toBe('/api/accounts/x/reactivate');
        expect(writeRequest({ kind: 'end-device', id: 'x', deviceId: 'd 1', erase: true })).toEqual({
            path: '/api/accounts/x/devices/d%201?erase=1',
            method: 'DELETE',
        });
        expect(writeRequest({ kind: 'end-device', id: 'x', deviceId: 'd', erase: false }).path).toBe(
            '/api/accounts/x/devices/d',
        );
    });
});

describe('sendWrite', () => {
    it('is done on a 2xx, with its body', async () => {
        const { fetch, calls } = fake(() => json(200, { ok: true }));
        expect(await sendWrite(fetch, { kind: 'sign-out', id: 'x' })).toEqual({ outcome: 'done', body: { ok: true } });
        expect(calls).toEqual([{ path: '/api/accounts/x/sessions', method: 'DELETE', json: undefined }]);
    });
    it('is refused by status and code, never the text', async () => {
        const { fetch } = fake(() => json(403, { error: 'Only the owner.', code: 'auth.owner_only' }));
        expect(await sendWrite(fetch, { kind: 'deactivate', id: 'x' })).toEqual({
            outcome: 'refused',
            status: 403,
            code: 'auth.owner_only',
        });
    });
    it('is no-answer on a 5xx or a failed request', async () => {
        expect(await sendWrite(fake(() => json(502, {})).fetch, { kind: 'deactivate', id: 'x' })).toEqual({
            outcome: 'no-answer',
        });
        expect(
            await sendWrite(fake(() => Promise.reject(new TypeError('offline'))).fetch, {
                kind: 'deactivate',
                id: 'x',
            }),
        ).toEqual({ outcome: 'no-answer' });
    });
    it('rethrows an abort', async () => {
        await expect(
            sendWrite(fake(() => Promise.reject(new AbortedError('/x'))).fetch, { kind: 'deactivate', id: 'x' }),
        ).rejects.toBeInstanceOf(AbortedError);
    });
});

describe('the roster', () => {
    it('reads the people', async () => {
        const read = await readRoster(fake(() => json(200, { people: [ada] })).fetch);
        expect(read.ok && read.value.map((person) => person.id)).toEqual(['acc-ada']);
    });
    it('leaves out a person it cannot read, and keeps the rest', () => {
        expect(parseRoster({ people: [ada, { id: 1 }, { ...ada, id: 'acc-bob', status: 'gone' }] })).toHaveLength(1);
        expect(parseRoster({})).toBeNull();
    });
    it('reads the fields the screens use, safely', () => {
        const person = parsePerson({
            id: 'p',
            name: 'Bob',
            status: 'invited',
            role: 'operator',
            signInLinkVia: 'sms',
        })!;
        expect(person).toMatchObject({
            role: 'member',
            owner: false,
            signInLinkVia: null,
            email: '',
            userId: '',
            sessions: 0,
            invite: null,
            lastActiveAt: null,
        });
        expect(parsePerson({ ...ada, status: 'deactivated', deactivated: false })!.deactivated).toBe(true);
    });
    it('says a refusal by its status and code', async () => {
        expect(await readRoster(fake(() => json(403, { error: 'No.', code: 'access.admin_only' })).fetch)).toEqual({
            ok: false,
            status: 403,
            code: 'access.admin_only',
        });
        expect(await readRoster(fake(() => Promise.reject(new TypeError('offline'))).fetch)).toEqual({
            ok: false,
            status: null,
            code: null,
        });
    });
});

describe('a person’s devices and the impact', () => {
    it('reads their devices from their account', async () => {
        const { fetch, calls } = fake(() => json(200, { devices: [] }));
        expect(await readPersonDevices(fetch, 'acc-ada')).toEqual({ ok: true, value: [] });
        expect(calls[0]!.path).toBe('/api/accounts/acc-ada/devices');
    });
    it('reads the impact, counts, keys and owned', () => {
        const impact = parseImpact({
            accountId: 'a',
            name: 'Bob',
            refusal: null,
            deactivated: false,
            sessions: 2,
            keys: [{ keyId: 'k', name: 'ci', account: 'Robot', accountId: 'sa', lastUsedAt: null, lastLiveKey: true }],
            rooms: { handedOver: 1 },
            owned: { apps: 2, spaces: 0 },
        })!;
        expect(impact.sessions).toBe(2);
        expect(impact.rooms).toEqual({ handedOver: 1, archived: 0 });
        expect(impact.owned).toEqual({ apps: 2 });
        expect(impact.keys[0]).toMatchObject({ account: 'Robot', lastLiveKey: true, lastUsedAt: null });
        expect(parseImpact({ refusal: 'x' })).toBeNull();
        expect(parseImpact({ sessions: 0, appsOwned: 3 })!.owned).toEqual({ apps: 3 });
    });
});

describe('links', () => {
    it('reads the invite’s password link, and the sent sign-in link', () => {
        expect(
            inviteLink({ link: { url: 'https://acme.example.com/r#t', expiresAt: '2026-12-30T00:00:00Z' } }),
        ).toEqual({
            url: 'https://acme.example.com/r#t',
            expiresAt: '2026-12-30T00:00:00Z',
            emailed: false,
        });
        expect(inviteLink({ account: {} })).toBeNull();
        expect(parseSentLink({ via: 'email', expiresAt: 'x' })).toEqual({ via: 'email', expiresAt: 'x' });
        expect(parseSentLink({ via: 'pigeon' })).toBeNull();
    });
});
