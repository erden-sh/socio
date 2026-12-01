import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { migrateDatabase } from '@socio/data/migrate';

import type { createApp } from '../src/server/app.js';
import type { BetterAuthProvider } from '../src/server/auth/better-auth.js';
import type { Mailer } from '../src/server/auth/mailer.js';
import { authFromEnv } from '../src/server/composition/auth.js';
import { serverText } from '../src/server/composition/i18n.js';
import { schemas } from '../src/server/modules/index.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

// A password reset's email and an address check's go once the answer is
// out: Better Auth calls their senders for an existing account only, so an
// answer that waited for the send (its language's lookup, SMTP) would take
// longer for an account that exists. Whatever the mailer does (hang, fail),
// the answer is the one a missing account gets, and a failure is logged.

const ORIGIN = 'http://localhost:4310';
const PASSWORD = 'correct-horse-battery';
const KNOWN = 'ada@example.test';
const UNCONFIRMED = 'eve@example.test';
const UNKNOWN = 'nobody@example.test';

type Message = Parameters<Mailer['send']>[0];
type Mode = 'ok' | 'hang' | 'fail';

describe('account email sent after the answer', () => {
    const dir = mkdtempSync(join(tmpdir(), 'auth-email-after-'));
    let mode: Mode = 'ok';
    /** Every send started, in order, with how it was asked to end. */
    const started: { message: Message; mode: Mode }[] = [];
    let app: ReturnType<typeof createApp>;
    let provider: BetterAuthProvider;
    let dispose: () => Promise<void>;
    const errors = vi.fn();

    beforeAll(async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(errors);
        const path = join(dir, 'brain.sqlite');
        migrateDatabase(path, schemas, { backupDirectory: join(dir, 'backups') });
        const auth = authFromEnv(
            {
                AUTH_PROVIDER: 'betterauth',
                APP_ORIGIN: ORIGIN,
                SESSION_SECRET: 'auth-email-after-secret-0123456789',
                AUTH_TRUST_PROXY: 'true',
                AUTH_OPEN_SIGNUP: 'true',
            },
            '127.0.0.1',
            {
                database: path,
                hasher: {
                    hash: async (password: string) => `test:${password}`,
                    verify: async ({ hash, password }: { hash: string; password: string }) =>
                        hash === `test:${password}`,
                },
                mailer: {
                    send: (message) => {
                        started.push({ message, mode });
                        return mode === 'hang'
                            ? new Promise<void>(() => {})
                            : mode === 'fail'
                              ? Promise.reject(new Error('SMTP is down'))
                              : Promise.resolve();
                    },
                },
            },
        );
        provider = auth.provider as BetterAuthProvider;
        const runtime = await makeTestRuntime({
            database: path,
            config: { baseUrl: 'https://model.invalid', data: { userDataDir: dir } },
            app: { config: { mode: 'live', baseUrl: 'https://model.invalid' }, origin: [ORIGIN], auth },
        });
        ({ app, dispose } = runtime);
        await provider.start();
        await provider.createAccount({ email: KNOWN, name: 'Ada', role: 'admin', password: PASSWORD });
        // Signed up and not yet confirmed: an address check sends to her.
        const joined = await call('/api/auth/sign-up/email', { email: UNCONFIRMED, password: PASSWORD, name: 'Eve' });
        expect(joined.status).toBe(200);
        await vi.waitFor(() => expect(started.some((sent) => sent.message.to === UNCONFIRMED)).toBe(true));
    });
    afterAll(async () => {
        provider.close();
        await dispose();
        rmSync(dir, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    let ip = 0;
    /** Each call from its own address, so no rate limit answers instead. */
    function call(path: string, body: unknown) {
        return app.request(path, {
            method: 'POST',
            headers: {
                origin: ORIGIN,
                'content-type': 'application/json',
                'x-forwarded-for': `10.4.${Math.floor(++ip / 250)}.${ip % 250}`,
            },
            body: JSON.stringify(body),
        });
    }
    const answer = async (response: Response) => ({ status: response.status, body: await response.json() });
    const sendsTo = (to: string) => started.filter((sent) => sent.message.to === to).length;

    const routes = [
        {
            name: 'a password reset',
            path: '/api/auth/request-password-reset',
            known: KNOWN,
            body: (email: string) => ({ email, redirectTo: '/reset-password' }),
            failure: 'A password reset email failed: Error',
        },
        {
            name: 'an address check',
            path: '/api/auth/send-verification-email',
            known: UNCONFIRMED,
            body: (email: string) => ({ email }),
            failure: 'An email confirmation failed: Error',
        },
    ];

    for (const route of routes) {
        it(`${route.name}: answers while its email's send never ends, as for a missing account`, async () => {
            mode = 'hang';
            const before = sendsTo(route.known);
            const unknown = await answer(await call(route.path, route.body(UNKNOWN)));
            const known = await answer(await call(route.path, route.body(route.known)));
            expect(unknown.status).toBe(200);
            expect(known).toEqual(unknown);
            // The send did start, and is still pending.
            await vi.waitFor(() => expect(sendsTo(route.known)).toBe(before + 1));
            expect(started.at(-1)!.mode).toBe('hang');
            mode = 'ok';
        });

        it(`${route.name}: a failed send is logged, and the answer is a missing account's`, async () => {
            mode = 'fail';
            errors.mockClear();
            const unknown = await answer(await call(route.path, route.body(UNKNOWN)));
            const known = await answer(await call(route.path, route.body(route.known)));
            expect(unknown.status).toBe(200);
            expect(known).toEqual(unknown);
            await vi.waitFor(() => expect(errors).toHaveBeenCalledWith(route.failure));
            // No address, link or token in the log.
            for (const [line] of errors.mock.calls) {
                expect(String(line)).not.toMatch(/@|token|http/);
            }
            mode = 'ok';
        });
    }

    for (const route of routes) {
        it(`${route.name}: nothing of its email, the language's lookup included, starts before the answer`, async () => {
            // Nothing the existing account's branch awaits beyond the missing
            // one's: the send, and the lookup of the language that comes with
            // writing it, start once Better Auth's handler has answered (the
            // address check's 500 ms floor included).
            mode = 'ok';
            const lookups: string[] = [];
            provider.useServerText(
                serverText((userId) => {
                    lookups.push(userId);
                    return null;
                }),
            );
            const before = sendsTo(route.known);
            const response = await call(route.path, route.body(route.known));
            expect({ sends: sendsTo(route.known) - before, lookups: lookups.length }).toEqual({ sends: 0, lookups: 0 });
            expect(response.status).toBe(200);
            await vi.waitFor(() => expect(sendsTo(route.known)).toBe(before + 1));
            expect(lookups.length).toBe(1);
        });
    }
});
