import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AppSessionLinks, LINK_KEPT_MS, UNLINKED_SESSION_MS } from '@socio/data/app-session-links';
import { migrateDatabase } from '@socio/data/migrate';
import { appsSettingsFromEnv } from '@socio/foundation/apps/settings';
import { INSTALL_HEADER } from '@socio/shared/device-sign-in';

import { appsUpgrade, SESSION_RECHECK_MS } from '../src/server/apps/proxy.js';
import type { BetterAuthProvider } from '../src/server/auth/better-auth.js';
import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { MockAuthProvider } from '../src/server/auth/mock.js';
import { createSessionValue, SESSION_MAX_AGE_SECONDS } from '../src/server/auth/session.js';
import { authFromEnv } from '../src/server/composition/auth.js';
import { schemas } from '../src/server/modules/index.js';

import { expectSessionNamed } from './helpers/session-cookies.js';
import { makeTestRuntime } from './helpers/test-runtime.js';

// A session on the apps host belongs to the Socio session it was opened
// from and ends with it, whatever ends that one (`AppSessionLinks`).

const SECRET = 'test-session-secret-0123456789';
const ORIGIN = 'http://localhost:4310';
const PASSWORD = 'correct-horse-battery';
const APP_ID = 'tracker--dot-ab12cd';
const WEB = `http://${APP_ID}.apps.localhost:4310`;
const INSTALL_ID = 'A'.repeat(43);

/** One browser's cookies for one site. */
class Jar {
    private cookies = new Map<string, string>();
    store(response: Response, browser = true) {
        if (browser) {
            expectSessionNamed(response);
        }
        for (const header of response.headers.getSetCookie()) {
            const [pair] = header.split(';');
            const at = pair!.indexOf('=');
            if (/max-age=0/i.test(header)) {
                this.cookies.delete(pair!.slice(0, at));
            } else {
                this.cookies.set(pair!.slice(0, at), pair!.slice(at + 1));
            }
        }
        return response;
    }
    get header() {
        return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    }
}

const cleanups: (() => unknown)[] = [];
beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        await cleanup();
    }
    vi.restoreAllMocks();
});

/** Socio with one mini app, Ada's and shared with everyone, whose server answers every request. */
async function world(kind: 'betterauth' | 'mock' = 'betterauth', origin = ORIGIN) {
    const dir = mkdtempSync(join(tmpdir(), 'cb-app-links-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'brain.sqlite');
    migrateDatabase(path, schemas, { backupDirectory: join(dir, 'backups') });
    const auth =
        kind === 'mock'
            ? { provider: new MockAuthProvider(DEFAULT_MOCK_USERS, SECRET), secureCookies: false }
            : authFromEnv(
                  { AUTH_PROVIDER: 'betterauth', APP_ORIGIN: origin, SESSION_SECRET: SECRET, AUTH_TRUST_PROXY: 'true' },
                  '127.0.0.1',
                  {
                      database: path,
                      hasher: {
                          hash: async (password) => `test:${password}`,
                          verify: async ({ hash, password }) => hash === `test:${password}`,
                      },
                      mailer: { send: async () => undefined },
                  },
              );
    /** Requests the app's server has open. */
    const open = new Set<string>();
    const server: Server = createServer((request, response) => {
        open.add(request.url!);
        response.once('close', () => open.delete(request.url!));
        if (request.url === '/stream') {
            response.write('first');
        } else if (request.url !== '/slow') {
            response.end('from the app');
        }
    });
    server.on('upgrade', (request, socket) => {
        open.add(request.url!);
        socket.on('error', () => undefined);
        socket.once('close', () => open.delete(request.url!));
        // Read, or its end goes unseen.
        socket.resume();
        socket.once('end', () => socket.end());
        socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise((resolve) => server.close(resolve)));
    const { app, workspace, platform, dispose } = await makeTestRuntime({
        database: path,
        config: { sessionSecret: SECRET, apps: appsSettingsFromEnv({}, origin)! },
        app: { config: { mode: 'live', baseUrl: '' }, origin, auth },
    });
    const db = new DatabaseSync(path);
    cleanups.push(async () => {
        db.close();
        (auth.provider as Partial<BetterAuthProvider>).close?.();
        await dispose();
    });
    const { port } = server.address() as AddressInfo;
    platform.apps.useTargets(async () => ({ state: 'running', host: '127.0.0.1', port }));

    // Sign-ins are limited by address.
    const address = `10.1.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
    const call = async (jar: Jar, target: string, body?: unknown, headers: Record<string, string> = {}, method = '') =>
        jar.store(
            await app.request(new URL(target, origin).href, {
                method: method || (body === undefined ? 'GET' : 'POST'),
                headers: {
                    origin,
                    // The local sign-in takes no request that came through a proxy.
                    ...(kind === 'mock' ? {} : { 'x-forwarded-for': address }),
                    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
                    ...(jar.header ? { cookie: jar.header } : {}),
                    ...headers,
                },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            }),
            // The phone app's session has no such cookie.
            !(INSTALL_HEADER in headers),
        );
    const account = async (name: string) => {
        const email = `${name.toLowerCase()}@example.com`;
        await (auth.provider as BetterAuthProvider).createAccount({ email, name, role: 'member', password: PASSWORD });
        return db.prepare('SELECT id, appUserId FROM auth_user WHERE email = ?').get(email) as {
            id: string;
            appUserId: string;
        };
    };
    const signIn = async (name: string, jar = new Jar(), headers: Record<string, string> = {}) => {
        const answer = await call(
            jar,
            '/api/auth/sign-in/email',
            { email: `${name.toLowerCase()}@example.com`, password: PASSWORD },
            headers,
        );
        expect(answer.status).toBe(200);
        return jar;
    };
    const addApp = (ownerUserId: string) => {
        const seed = workspace.dots()[0]!;
        db.prepare(
            `INSERT INTO apps(id, slug, name, description, dotId, ownerUserId, port, datasets, public, sharedSpaceId, status, config, createdAt, updatedAt)
             VALUES (?, 'tracker', 'Tracker', '', ?, ?, 3000, '[]', 0, ?, 'ephemeral', '{}', 1, 1)`,
        ).run(APP_ID, seed.id, ownerUserId, seed.spaceId);
    };
    /** Opens the app from Socio, as its Open button does: the app's own cookies. */
    const openApp = async (socio: Jar, headers: Record<string, string> = {}) => {
        const launched = await call(socio, `/api/apps/${APP_ID}/launch`, {}, headers);
        expect(launched.status).toBe(200);
        const jar = new Jar();
        expect((await call(jar, ((await launched.json()) as { url: string }).url)).status).toBe(303);
        expect(await ask(jar)).toBe(200);
        return jar;
    };
    const ask = async (jar: Jar) => (await call(jar, `${WEB}/data`)).status;
    return { app, platform, open, auth, db, call, account, signIn, addApp, openApp, ask };
}

/** Ada with the app open in this browser, and in another one that stays signed in. */
async function open() {
    const w = await world();
    const ada = await w.account('Ada');
    w.addApp(ada.appUserId);
    const browser = await w.signIn('Ada');
    const app = await w.openApp(browser);
    const otherBrowser = await w.signIn('Ada');
    const elsewhere = await w.openApp(otherBrowser);
    return { ...w, ada, browser, app, otherBrowser, elsewhere };
}

it.each(['/api/auth/logout', '/api/auth/sign-out'])('ends with a sign-out (%s), and only there', async (path) => {
    const w = await open();
    expect((await w.call(w.browser, path, {})).status).toBe(200);
    expect(await w.ask(w.app)).toBe(401);
    expect(await w.ask(w.elsewhere)).toBe(200);
});

it('ends when another account signs in in the same browser', async () => {
    const w = await open();
    await w.account('Bob');
    const before = w.browser.header;
    await w.signIn('Bob', w.browser);
    expect(w.browser.header).not.toBe(before);
    expect(await w.ask(w.app)).toBe(401);
    expect(await w.ask(w.elsewhere)).toBe(200);
    // The replaced session has ended itself, too.
    const old = await w.call(new Jar(), '/api/workspace', undefined, { cookie: before });
    expect(old.status).toBe(401);
});

it('ends the replaced session over https too, where the cookies have other names', async () => {
    const w = await world('betterauth', 'https://brain.example.com');
    const ada = await w.account('Ada');
    await w.account('Bob');
    const browser = await w.signIn('Ada');
    expect(browser.header).toContain('__Host-');
    await w.signIn('Bob', browser);
    const left = w.db.prepare('SELECT count(*) AS n FROM auth_session WHERE userId = ?').get(ada.id);
    expect(left).toEqual({ n: 0 });
});

it('ends when every session is signed out', async () => {
    const w = await open();
    expect((await w.call(w.browser, '/api/auth/revoke-sessions', {})).status).toBe(200);
    expect(await w.ask(w.app)).toBe(401);
    expect(await w.ask(w.elsewhere)).toBe(401);
});

it('ends when the device it was opened on is removed', async () => {
    const w = await open();
    const device = { [INSTALL_HEADER]: INSTALL_ID, 'user-agent': 'Socio/0.6.1 (iPhone; iOS 26)' };
    const phone = await w.signIn('Ada', new Jar(), device);
    const onPhone = await w.openApp(phone, device);
    const { id } = w.db.prepare('SELECT id FROM auth_device WHERE userId = ?').get(w.ada.id) as { id: string };
    expect((await w.call(w.browser, `/api/auth/devices/${id}`, {}, {}, 'DELETE')).status).toBe(200);
    expect(await w.ask(onPhone)).toBe(401);
    expect(await w.ask(w.app)).toBe(200);
});

it('ends when the session expires, and when its row is simply gone', async () => {
    const w = await open();
    const [first, second] = w.db.prepare('SELECT id FROM auth_session ORDER BY createdAt, rowid').all() as {
        id: string;
    }[];
    w.db
        .prepare('UPDATE auth_session SET expiresAt = ? WHERE id = ?')
        .run(new Date(Date.now() - 1000).toISOString(), first!.id);
    expect(await w.ask(w.app)).toBe(401);
    expect(await w.ask(w.elsewhere)).toBe(200);
    w.db.prepare('DELETE FROM auth_session WHERE id = ?').run(second!.id);
    expect(await w.ask(w.elsewhere)).toBe(401);
});

it('goes on under the new session after a changed password or signing in again', async () => {
    const w = await open();
    const changed = await w.call(w.browser, '/api/auth/change-password', {
        currentPassword: PASSWORD,
        newPassword: PASSWORD,
        revokeOtherSessions: true,
    });
    expect(changed.status).toBe(200);
    expect(await w.ask(w.app)).toBe(200);
    // The other browser was signed out by it, and its app stays out: nothing of it moved here,
    // nor does it come back when she signs in again, there or here.
    expect(await w.ask(w.elsewhere)).toBe(401);
    await w.signIn('Ada', w.browser);
    expect(await w.ask(w.app)).toBe(200);
    await w.signIn('Ada', w.otherBrowser);
    expect(await w.ask(w.elsewhere)).toBe(401);
    // And it still ends with the session it is under now.
    await w.call(w.browser, '/api/auth/logout', {});
    expect(await w.ask(w.app)).toBe(401);
});

it('takes no code whose session has ended', async () => {
    const w = await open();
    const launched = await w.call(w.browser, `/api/apps/${APP_ID}/launch`, {});
    const { url } = (await launched.json()) as { url: string };
    await w.call(w.browser, '/api/auth/logout', {});
    expect((await w.call(new Jar(), url)).status).toBe(403);
});

it('refuses nobody as signed out while the database can’t be read', async () => {
    const w = await open();
    const live = vi.spyOn(w.auth.provider, 'sessionLive').mockImplementation(() => {
        throw Object.assign(new Error('database is locked'), {
            code: 'ERR_SQLITE_ERROR',
            errcode: 5,
            errstr: 'database is locked',
        });
    });
    expect(await w.ask(w.app)).toBe(503);
    live.mockRestore();
    expect(await w.ask(w.app)).toBe(200);
});

it('lets a session an earlier release made run out, after twelve hours at most', async () => {
    const w = await open();
    // As that release stores them: codes by position, sessions with no link.
    w.db.prepare('INSERT INTO app_launch_codes VALUES (?, ?, ?, ?, ?)').run('h', APP_ID, w.ada.appUserId, '/', 1);
    w.db.prepare('DELETE FROM app_session_links').run();
    expect(await w.ask(w.app)).toBe(200);
    w.db
        .prepare('UPDATE app_sessions SET createdAt = ?, expiresAt = ?')
        .run(Date.now() - UNLINKED_SESSION_MS - 1000, Date.now() + UNLINKED_SESSION_MS);
    expect(await w.ask(w.app)).toBe(401);
});

it('keeps a link longer than its session, so an ended one never passes for an earlier release’s', async () => {
    const w = await open();
    await w.call(w.browser, '/api/auth/logout', {});
    const { expiresAt } = w.db.prepare('SELECT max(expiresAt) AS expiresAt FROM app_sessions').get() as {
        expiresAt: number;
    };
    const links = new AppSessionLinks(w.db);
    const linked = () =>
        w.db.prepare('SELECT count(*) AS n FROM app_sessions s JOIN app_session_links l ON l.hash = s.hash').get() as {
            n: number;
        };
    // Another app is opened, which cleans up: in the moment the session expires, and hours after it.
    for (const later of [0, LINK_KEPT_MS - 60_000]) {
        await links.add(`at ${later}`, 'another', expiresAt + LINK_KEPT_MS, expiresAt + later);
        expect(linked()).toEqual({ n: 2 });
        expect(await w.ask(w.app)).toBe(401);
    }
    // In the end they go: the table doesn't grow for good.
    await links.add('last', 'another', expiresAt + 9 * LINK_KEPT_MS, expiresAt + 3 * LINK_KEPT_MS);
    expect(w.db.prepare('SELECT hash FROM app_session_links').all()).toEqual([{ hash: 'last' }]);
});

it('takes a code in its last moment with its link, however late the clean-up', async () => {
    const w = await open();
    const launched = await w.call(w.browser, `/api/apps/${APP_ID}/launch`, {});
    const { url } = (await launched.json()) as { url: string };
    // Another process, its clock a minute ahead, cleans up first; then the person signs out.
    await new AppSessionLinks(w.db).add('other', 'another', Date.now() + LINK_KEPT_MS, Date.now() + 2 * 60_000);
    await w.call(w.browser, '/api/auth/logout', {});
    expect((await w.call(new Jar(), url)).status).toBe(403);
});

it('holds for the local sign-in too: a sign-out, and another person picked', async () => {
    const w = await world('mock');
    w.addApp('alice');
    const pick = (jar: Jar, userId: string) => w.call(jar, '/api/auth/mock/login', { userId });
    for (const end of [(jar: Jar) => w.call(jar, '/api/auth/logout', {}), (jar: Jar) => pick(jar, 'bob')]) {
        const browser = new Jar();
        await pick(browser, 'alice');
        const app = await w.openApp(browser);
        await end(browser);
        expect(await w.ask(app)).toBe(401);
    }
});

it('tells the local sign-in’s sessions apart, and ends them with their time and the process', async () => {
    const provider = new MockAuthProvider(DEFAULT_MOCK_USERS, SECRET);
    const request = (value: string) => new Request(ORIGIN, { headers: { cookie: `cb_session=${value}` } });
    const idOf = async (value: string) => (await provider.sessionOf(request(value)))!.sessionId;
    // Two browsers, the same person, the same second.
    const [here, elsewhere] = [createSessionValue(SECRET, 'alice'), createSessionValue(SECRET, 'alice')];
    const [hereId, elsewhereId] = [await idOf(here), await idOf(elsewhere)];
    await provider.logout(request(here));
    expect([provider.sessionLive(hereId), provider.sessionLive(elsewhereId)]).toEqual([false, true]);
    // Started again, even within the same second, it can't know who signed out before.
    expect(new MockAuthProvider(DEFAULT_MOCK_USERS, SECRET).sessionLive(hereId)).toBe(false);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + (SESSION_MAX_AGE_SECONDS + 60) * 1000);
    expect(provider.sessionLive(elsewhereId)).toBe(false);
});

it('opens an app again after a restart with the local sign-in', async () => {
    const w = await world('mock');
    w.addApp('alice');
    const browser = new Jar();
    await w.call(browser, '/api/auth/mock/login', { userId: 'alice' });
    const app = await w.openApp(browser);
    // What a new process has of its own: its name, and no list of ended sessions.
    const { process, ended } = new MockAuthProvider(DEFAULT_MOCK_USERS, SECRET) as unknown as Record<string, unknown>;
    Object.assign(w.auth.provider, { process, ended });
    expect(await w.ask(app)).toBe(401);
    const again = await w.openApp(browser);
    await w.call(browser, '/api/auth/logout', {});
    expect(await w.ask(again)).toBe(401);
});

it.each(['/stream', '/slow', '/socket'])('ends what is still open when its session ends: %s', async (path) => {
    // Only the recheck's timer is fake: the test moves it on.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    cleanups.push(() => vi.useRealTimers());
    const w = await open();
    const front = createServer();
    const upgrade = appsUpgrade(w.platform.apps);
    front.on('upgrade', (request, socket, head) => upgrade(request, socket, head) || socket.destroy());
    await new Promise<void>((resolve) => front.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise((resolve) => front.close(resolve)));
    /** Resolves with how it ended: a stream or a socket cut off, or a refusal. */
    const start = (jar: Jar): Promise<unknown> => {
        if (path !== '/socket') {
            return w.call(jar, `${WEB}${path}`).then((answer) =>
                answer.text().then(
                    () => answer.status,
                    () => 'cut off',
                ),
            );
        }
        const socket = connect({ host: '127.0.0.1', port: (front.address() as AddressInfo).port });
        cleanups.push(() => socket.destroy());
        socket.write(
            `GET ${path} HTTP/1.1\r\nHost: ${new URL(WEB).host}\r\nOrigin: ${WEB}\r\nCookie: ${jar.header}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`,
        );
        socket.resume();
        return new Promise((resolve) => socket.once('close', () => resolve('cut off')));
    };
    const here = start(w.app);
    await vi.waitFor(() => expect(w.open.has(path)).toBe(true));
    // While the session goes on, and while nobody can tell, it stays open.
    vi.advanceTimersByTime(SESSION_RECHECK_MS);
    const read = vi.spyOn(w.auth.provider, 'sessionLive').mockImplementation(() => {
        throw new Error('database is locked');
    });
    vi.advanceTimersByTime(SESSION_RECHECK_MS);
    await new Promise((resolve) => setTimeout(resolve, 50));
    read.mockRestore();
    expect(w.open.has(path)).toBe(true);
    await w.call(w.browser, '/api/auth/logout', {});
    vi.advanceTimersByTime(SESSION_RECHECK_MS);
    expect(await here).toBe(path === '/slow' ? 401 : 'cut off');
    // The app hears of it, too.
    await vi.waitFor(() => expect(w.open.has(path)).toBe(false));
});
