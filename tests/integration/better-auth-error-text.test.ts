import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { PASSKEY_ERROR_CODES } from '@better-auth/passkey';
import { BASE_ERROR_CODES } from 'better-auth';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { migrateDatabase } from '@socio/data/migrate';
import { createReactI18n } from '@socio/i18n/react';
import { errorEntry, readApiErrorBody } from '@socio/shared/api-error';
import { DEACTIVATED_MESSAGE } from '@socio/shared/auth';

import { BETTER_AUTH_ERROR_KEYS, EXISTENCE_HIDING } from '../../packages/client/src/i18n/better-auth-errors';
import { errorText, errorTranslator } from '../../packages/client/src/i18n/error-text';
import { ApiError } from '../../packages/client/src/lib/api';
import englishAuth from '../../packages/i18n/locales/en-US/errors.auth.json' with { type: 'json' };
import englishCommon from '../../packages/i18n/locales/en-US/errors.common.json' with { type: 'json' };
import notesAuth from '../../packages/i18n/notes/errors.auth.json' with { type: 'json' };
import notesCommon from '../../packages/i18n/notes/errors.common.json' with { type: 'json' };
import type { createApp } from '../../src/server/app.js';
import type { BetterAuthProvider } from '../../src/server/auth/better-auth.js';
import { authFromEnv } from '../../src/server/composition/auth.js';
import { schemas } from '../../src/server/modules/index.js';
import { makeTestRuntime } from '../helpers/test-runtime.js';

// Better Auth's own error codes on the web (docs/I18N.md, "Better Auth's
// codes"): the client's list (packages/client/src/i18n/better-auth-errors.ts)
// against the installed Better Auth and the en-US dictionary, and the codes
// that hide whether an account exists, asked of a real server every way a
// stranger could, worded by the client in en-US and es-419.

type Dictionary = { [key: string]: string | Dictionary };
/** The en-US namespaces the sign-in screens' codes are in (errorEntry), and their notes. */
const english: Record<string, Dictionary> = { 'errors.auth': englishAuth, 'errors.common': englishCommon };
const notes: Record<string, Record<string, string>> = { 'errors.auth': notesAuth, 'errors.common': notesCommon };
/** An error key's en-US words, from its namespace. */
const lookup = (full: string): unknown => {
    const { ns, key } = errorEntry(full)!;
    return key.split('.').reduce<unknown>((node, part) => (node as Dictionary | undefined)?.[part], english[ns]);
};
const noted = (full: string) => {
    const { ns, key } = errorEntry(full)!;
    return Object.hasOwn(notes[ns] ?? {}, key);
};

/** Better Auth's codes, as the installed version names them, with their English. */
const BETTER_AUTH: Readonly<Record<string, string>> = {
    ...Object.fromEntries(Object.values(BASE_ERROR_CODES).map(({ code, message }) => [code, message])),
    ...Object.fromEntries(Object.values(PASSKEY_ERROR_CODES).map(({ code, message }) => [code, message])),
    // The admin plugin's, sent with the message Socio gives it.
    BANNED_USER: DEACTIVATED_MESSAGE,
};

/**
 * es-419 for the test only: placeholders marked as such, never the
 * dictionary's (which may not have these keys yet).
 */
const PLACEHOLDER = (key: string) => `[es-419 placeholder] ${key}`;
const es419 = (): Record<string, Dictionary> => {
    const namespaces: Record<string, Dictionary> = {};
    for (const full of new Set(Object.values(BETTER_AUTH_ERROR_KEYS))) {
        const { ns, key } = errorEntry(full)!;
        const parts = key.split('.');
        let node = (namespaces[ns] ??= {});
        for (const part of parts.slice(0, -1)) {
            node = (node[part] ??= {}) as Dictionary;
        }
        node[parts.at(-1)!] = PLACEHOLDER(full);
    }
    return namespaces;
};

const translatorFor = (locale: string) => {
    const i18n = createReactI18n({
        locale,
        resources: { 'en-US': english, 'es-419': es419() } as never,
        namespaces: Object.keys(english),
    });
    return errorTranslator(i18n, i18n.t);
};

/** The client's error for a server's answer, as `api()` makes it. */
const asClientError = (status: number, body: unknown) => {
    const read = readApiErrorBody(body);
    return new ApiError(read?.error ?? `Request failed (${status}).`, status, read?.code, read?.params);
};

describe("the client's list of Better Auth's codes", () => {
    it('names only codes the installed Better Auth has, each with a key the dictionary words and a note', () => {
        const codes = Object.keys(BETTER_AUTH_ERROR_KEYS);
        expect(codes.filter((code) => !(code in BETTER_AUTH))).toEqual([]);
        const keys = [...new Set(Object.values(BETTER_AUTH_ERROR_KEYS))];
        expect(keys.filter((key) => typeof lookup(key) !== 'string')).toEqual([]);
        expect(keys.filter((key) => !noted(key))).toEqual([]);
    });

    it('has every auth.ba key in use, and no other', () => {
        const ba = Object.keys(englishAuth.ba).map((key) => `auth.ba.${key}`);
        const used = new Set(Object.values(BETTER_AUTH_ERROR_KEYS).filter((key) => key.startsWith('auth.ba.')));
        expect(ba.sort()).toEqual([...used].sort());
    });

    it("gives each auth.ba key Better Auth's own English, so a translation starts from no more than it says", () => {
        for (const key of new Set(Object.values(BETTER_AUTH_ERROR_KEYS))) {
            if (!key.startsWith('auth.ba.')) {
                continue;
            }
            const code = key.slice('auth.ba.'.length).toUpperCase();
            expect(lookup(key), key).toBe(BETTER_AUTH[code]);
        }
    });

    it('shares a key only between codes that say the same', () => {
        // Each key's codes, where there is more than one.
        const shared = Object.entries(BETTER_AUTH_ERROR_KEYS).reduce<Record<string, string[]>>(
            (byKey, [code, key]) => ({ ...byKey, [key]: [...(byKey[key] ?? []), code] }),
            {},
        );
        expect(Object.fromEntries(Object.entries(shared).filter(([, codes]) => codes.length > 1))).toEqual({
            // "Failed to create session" and the passkey plugin's "Unable to create session".
            'auth.ba.failed_to_create_session': ['FAILED_TO_CREATE_SESSION', 'UNABLE_TO_CREATE_SESSION'],
        });
    });

    it('maps each existence-hiding group to one key', () => {
        for (const group of EXISTENCE_HIDING) {
            expect(new Set(group.codes.map((code) => BETTER_AUTH_ERROR_KEYS[code])).size, group.where).toBe(1);
            expect(
                group.codes.every((code) => code in BETTER_AUTH_ERROR_KEYS),
                group.where,
            ).toBe(true);
        }
    });
});

const ORIGIN = 'http://localhost:4310';
const PASSWORD = 'correct-horse-battery';
const KNOWN = 'ada@example.test';
const NO_PASSWORD = 'bea@example.test';
const UNKNOWN = 'nobody@example.test';

describe('existence-hiding codes, from a real server to the words', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ba-error-text-'));
    const mails: { to: string; text?: string }[] = [];
    let app: ReturnType<typeof createApp>;
    let provider: BetterAuthProvider;
    let dispose: () => Promise<void>;
    let db: DatabaseSync;
    let ip = 0;
    /** Each call from its own address, so no rate limit answers instead. */
    const call = async (path: string, body: unknown) => {
        const response = await app.request(path, {
            method: 'POST',
            headers: {
                origin: ORIGIN,
                'x-forwarded-for': `10.3.${Math.floor(++ip / 250)}.${ip % 250}`,
                'content-type': 'application/json',
            },
            body: JSON.stringify(body),
        });
        return { status: response.status, body: (await response.json().catch(() => null)) as unknown };
    };

    beforeAll(async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const path = join(dir, 'brain.sqlite');
        migrateDatabase(path, schemas, { backupDirectory: join(dir, 'backups') });
        const auth = authFromEnv(
            {
                AUTH_PROVIDER: 'betterauth',
                APP_ORIGIN: ORIGIN,
                SESSION_SECRET: 'ba-error-text-secret-0123456789',
                AUTH_TRUST_PROXY: 'true',
            },
            '127.0.0.1',
            {
                database: path,
                hasher: {
                    hash: async (password: string) => `test:${password}`,
                    verify: async ({ hash, password }: { hash: string; password: string }) =>
                        hash === `test:${password}`,
                },
                mailer: { send: async (message) => void mails.push(message) },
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
        // An account that signs in another way: no password.
        await provider.createAccount({ email: NO_PASSWORD, name: 'Bea', role: 'member' });
        db = new DatabaseSync(path);
        // About 1 s idle and 3 s under load: migrating, building the
        // dictionaries from source and starting Better Auth. A gate host
        // running the whole suite can be slower still, so this hook gets the
        // headroom ssr-document.test.ts gives its server's start.
    }, 60_000);
    afterAll(async () => {
        db.close();
        provider.close();
        await dispose();
        rmSync(dir, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    /** What each case shows in en-US and es-419, and the codes the server sent. */
    const worded = (answers: { status: number; body: unknown }[]) => {
        const errors = answers.map(({ status, body }) => asClientError(status, body));
        return {
            codes: [...new Set(errors.map((error) => error.code))],
            'en-US': [
                ...new Set(errors.map((error) => errorText(error, 'Could not sign in.', translatorFor('en-US')))),
            ],
            'es-419': [
                ...new Set(errors.map((error) => errorText(error, 'Could not sign in.', translatorFor('es-419')))),
            ],
        };
    };

    it('password sign-in: no such account, no password and a wrong password read alike', async () => {
        const answers = [
            await call('/api/auth/sign-in/email', { email: UNKNOWN, password: 'whatever-it-is' }),
            await call('/api/auth/sign-in/email', { email: NO_PASSWORD, password: 'whatever-it-is' }),
            await call('/api/auth/sign-in/email', { email: KNOWN, password: 'whatever-it-is' }),
        ];
        expect(answers.map(({ status }) => status)).toEqual([401, 401, 401]);
        expect(worded(answers)).toEqual({
            codes: EXISTENCE_HIDING.find((group) => group.where === 'sign-in/email')!.codes,
            'en-US': [BASE_ERROR_CODES.INVALID_EMAIL_OR_PASSWORD.message],
            'es-419': [PLACEHOLDER('auth.ba.invalid_email_or_password')],
        });
    });

    it('a password link: one nobody made, an expired one and a used one read alike', async () => {
        await call('/api/auth/request-password-reset', { email: KNOWN, redirectTo: '/reset-password' });
        await vi.waitFor(() => expect(mails.some((mail) => mail.to === KNOWN)).toBe(true));
        const token = (text: string | undefined) => /[?&]token=([^\s&]+)/.exec(text ?? '')?.[1];
        const used = token(mails.find((mail) => mail.to === KNOWN)!.text)!;
        expect(used).toBeTruthy();
        expect(
            (await call('/api/auth/reset-password', { token: used, newPassword: 'another-horse-battery' })).status,
        ).toBe(200);
        mails.length = 0;
        await call('/api/auth/request-password-reset', { email: KNOWN, redirectTo: '/reset-password' });
        await vi.waitFor(() => expect(mails.some((mail) => mail.to === KNOWN)).toBe(true));
        const expired = token(mails.find((mail) => mail.to === KNOWN)!.text)!;
        // A minute ago, in the form Better Auth stored it.
        const identifier = `reset-password:${expired}`;
        const row = db.prepare('SELECT expiresAt FROM auth_verification WHERE identifier = ?').get(identifier) as {
            expiresAt: unknown;
        };
        const past = Date.now() - 60_000;
        const changed = db
            .prepare('UPDATE auth_verification SET expiresAt = ? WHERE identifier = ?')
            .run(typeof row.expiresAt === 'number' ? past : new Date(past).toISOString(), identifier);
        expect(changed.changes).toBe(1);
        const answers = [
            await call('/api/auth/reset-password', { token: 'nobody-made-this-link', newPassword: PASSWORD }),
            await call('/api/auth/reset-password', { token: expired, newPassword: PASSWORD }),
            await call('/api/auth/reset-password', { token: used, newPassword: PASSWORD }),
        ];
        expect(answers.map(({ status }) => status)).toEqual([400, 400, 400]);
        expect(worded(answers)).toEqual({
            codes: EXISTENCE_HIDING.find((group) => group.where === 'reset-password')!.codes,
            'en-US': [BASE_ERROR_CODES.INVALID_TOKEN.message],
            'es-419': [PLACEHOLDER('auth.ba.invalid_token')],
        });
    });
});
