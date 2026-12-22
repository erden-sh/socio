import { describe, expect, it } from 'vitest';

import type { AuthedFetch, AuthedRequestInit } from '../../src/net/authed-fetch';
import { deviceEndPath, endDevice, readDevices, revokeAllSessions } from '../../src/net/devices';
import { AbortedError } from '../../src/net/errors';

// My devices' requests (src/net/devices.ts) against a fake authedFetch: the web's routes and
// bodies, every failure a status or none, never the server's text, and only an abort rejects.

const phone = {
    id: 'dev-1',
    label: 'Ada’s iPhone',
    platform: 'ios',
    variant: 'production',
    state: 'active',
    signInMethod: 'password',
    createdAt: '2026-11-02T09:00:00.000Z',
    lastSeenAt: '2026-12-22T09:00:00.000Z',
    current: true,
};

function fake(respond: (path: string, init: AuthedRequestInit | undefined) => Response | Promise<Response>) {
    const calls: { path: string; init: AuthedRequestInit | undefined }[] = [];
    const fetch: AuthedFetch = async (path, init) => {
        calls.push({ path, init });
        return respond(path, init);
    };
    return { fetch, calls };
}

const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('readDevices', () => {
    it('reads the list the server sends', async () => {
        const { fetch, calls } = fake(() => json(200, { devices: [phone] }));
        expect(await readDevices(fetch)).toEqual({ kind: 'devices', devices: [phone] });
        expect(calls.map((call) => [call.path, call.init?.method])).toEqual([['/api/auth/devices', undefined]]);
    });

    it('fails with the status on a refusal, a body it can’t read and one of another shape', async () => {
        expect(await readDevices(fake(() => json(500, { error: 'Boom.' })).fetch)).toEqual({
            kind: 'failed',
            status: 500,
        });
        expect(await readDevices(fake(() => new Response('{not json', { status: 200 })).fetch)).toEqual({
            kind: 'failed',
            status: 200,
        });
        expect(await readDevices(fake(() => json(200, { devices: [{ id: 1 }] })).fetch)).toEqual({
            kind: 'failed',
            status: 200,
        });
    });

    it('fails with no status when nothing answers, and rejects only an abort', async () => {
        expect(await readDevices(fake(() => Promise.reject(new TypeError('offline'))).fetch)).toEqual({
            kind: 'failed',
            status: null,
        });
        await expect(
            readDevices(fake(() => Promise.reject(new AbortedError('/api/auth/devices'))).fetch),
        ).rejects.toBeInstanceOf(AbortedError);
    });
});

describe('endDevice', () => {
    it('signs a device out, or out and erases it, at the web’s path', async () => {
        const { fetch, calls } = fake(() => json(200, { ok: true }));
        expect(await endDevice(fetch, 'dev/2', false)).toEqual({ ok: true });
        expect(await endDevice(fetch, 'dev/2', true)).toEqual({ ok: true });
        expect(calls.map((call) => [call.path, call.init?.method])).toEqual([
            ['/api/auth/devices/dev%2F2', 'DELETE'],
            ['/api/auth/devices/dev%2F2?erase=1', 'DELETE'],
        ]);
        expect(deviceEndPath('a b', true)).toBe('/api/auth/devices/a%20b?erase=1');
    });

    it('says the refusal’s status, or none without an answer', async () => {
        expect(await endDevice(fake(() => json(404, { code: 'auth.device_not_found' })).fetch, 'x', false)).toEqual({
            ok: false,
            status: 404,
        });
        expect(await endDevice(fake(() => Promise.reject(new TypeError('offline'))).fetch, 'x', true)).toEqual({
            ok: false,
            status: null,
        });
    });
});

describe('revokeAllSessions', () => {
    it('posts {} to Better Auth’s revoke-sessions', async () => {
        const { fetch, calls } = fake(() => json(200, { status: true }));
        expect(await revokeAllSessions(fetch)).toEqual({ ok: true });
        expect(calls).toEqual([
            { path: '/api/auth/revoke-sessions', init: { method: 'POST', json: {}, signal: undefined } },
        ]);
    });

    it('says a refusal’s status', async () => {
        expect(await revokeAllSessions(fake(() => json(401, {})).fetch)).toEqual({ ok: false, status: 401 });
    });
});
