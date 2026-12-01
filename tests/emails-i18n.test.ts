import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { migrateDatabase } from '@socio/data/migrate';
import { openDatabase } from '@socio/data/open';

import type { createApp } from '../src/server/app.js';
import { renderAccountMail, type AccountMail } from '../src/server/auth/account-mail.js';
import type { BetterAuthProvider } from '../src/server/auth/better-auth.js';
import { authCli } from '../src/server/auth/cli.js';
import { authFromEnv } from '../src/server/composition/auth.js';
import { workspaceStoreParts } from '../src/server/composition/workspace-parts.js';
import { loadI18nCatalog } from '../src/server/i18n/catalog.js';
import { createServerText } from '../src/server/i18n/server-text.js';
import { schemas } from '../src/server/modules/index.js';
import { WorkspaceStore } from '../src/server/workspace/workspace.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

// Account email (sign-in links and codes, password links, address checks,
// Google and Apple notices) in the recipient's language: the account's
// saved one, else the request's, else en-US. The language is looked up only
// where the email goes out, so a route's answer is the same whether or not
// the account exists.

const ORIGIN = 'http://localhost:4310';
const PASSWORD = 'correct-horse-battery';
/** Every character a channel might parse as markup: HTML's, and Markdown's. */
const NAME = 'A<b & *c_d*';

/** Part of a Latin American Spanish dictionary: `passwordReset.ignore` and `socialLinked.contact` are missing. */
const SPANISH = {
    signInLink: {
        subject: 'Tu enlace para entrar a $t(common:product)',
        body_one: 'Tu enlace para entrar a $t(common:product) (sirve una vez, por {{count}} minuto):',
        body_many: 'Tu enlace para entrar a $t(common:product) (sirve una vez, por {{count}} minutos):',
        body_other: 'Tu enlace para entrar a $t(common:product) (sirve una vez, por {{count}} minutos):',
    },
    signInCode: {
        subject: 'Tu código para entrar a $t(common:product)',
        intro: 'Tu código para entrar a $t(common:product): {{code}}',
        use_one:
            'Escríbelo solo en la app de $t(common:product) de tu dispositivo. Sirve una vez, por {{count}} minuto.',
        use_many:
            'Escríbelo solo en la app de $t(common:product) de tu dispositivo. Sirve una vez, por {{count}} minutos.',
        use_other:
            'Escríbelo solo en la app de $t(common:product) de tu dispositivo. Sirve una vez, por {{count}} minutos.',
        open: 'Abrir en la app de $t(common:product):',
    },
    passwordReset: {
        subject: 'Restablece tu contraseña de $t(common:product)',
        body: 'Elige una contraseña nueva aquí (el enlace sirve por una hora):',
    },
    invite: {
        subject: 'Tu cuenta de $t(common:product)',
        body: 'Elige tu contraseña aquí (el enlace sirve por tres días):',
    },
    verifyEmail: {
        subject: 'Confirma tu correo de $t(common:product)',
        body: 'Confirma tu dirección de correo aquí:',
    },
    socialLinked: {
        subject: 'Se agregó el acceso con {{provider}} a tu cuenta en {{origin}}',
        added: 'Se agregó el acceso con {{provider}} a tu cuenta de $t(common:product) en {{origin}}.',
        why: 'Alguien entró con una cuenta de {{provider}} que usa esta dirección, y {{provider}} la confirmó.',
        remove: 'Puedes quitarlo en Configuración → Cuenta:',
    },
};

const cleanup: (() => unknown)[] = [];

/** The en-US dictionaries and the Spanish above, built in memory, every locale offered. */
function fixtureCatalog() {
    const dir = mkdtempSync(join(tmpdir(), 'socio-emails-i18n-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const write = (locale: string, ns: string, body: string) => {
        mkdirSync(join(dir, locale), { recursive: true });
        writeFileSync(join(dir, locale, `${ns}.json`), body);
    };
    write('en-US', 'common', readFileSync('packages/i18n/locales/en-US/common.json', 'utf8'));
    // The real en-US words, but with the workspace's address in one subject:
    // no real subject holds a value a person or workspace sets, and this
    // shows a subject's values are written as they are.
    const english = JSON.parse(readFileSync('packages/i18n/locales/en-US/emails.json', 'utf8'));
    english.socialLinked.subject = '{{provider}} sign-in was added to your $t(common:product) account at {{origin}}';
    write('en-US', 'emails', JSON.stringify(english));
    write('es-419', 'emails', JSON.stringify(SPANISH));
    const loaded = loadI18nCatalog({
        buildDir: join(dir, 'no-build'),
        sourceDir: dir,
        preferSources: true,
        release: 't',
    });
    const manifest = loaded.manifest();
    const offered = {
        ...manifest,
        locales: Object.fromEntries(
            Object.entries(manifest.locales).map(([tag, entry]) => [
                tag,
                { ...entry, coverage: 1, missingEssential: 0 },
            ]),
        ),
    };
    return { manifest: () => offered, file: loaded.file };
}

afterAll(() => {
    for (const step of cleanup.splice(0).reverse()) {
        step();
    }
});

describe('renderAccountMail', () => {
    const text = createServerText({ catalog: fixtureCatalog(), preference: () => null });
    const render = (locale: string, mail: AccountMail) => renderAccountMail(text, locale, mail);

    it('escapes values in the HTML part only, and never in the subject or the text', () => {
        const mail = render('es-419', { kind: 'socialLinked', provider: 'google', origin: NAME });
        expect(mail.subject).toBe('Se agregó el acceso con Google a tu cuenta en A<b & *c_d*');
        expect(mail.text).toBe(
            [
                'Se agregó el acceso con Google a tu cuenta de Socio en A<b & *c_d*.',
                'Alguien entró con una cuenta de Google que usa esta dirección, y Google la confirmó.',
                'Puedes quitarlo en Configuración → Cuenta:',
                'A<b & *c_d*/settings/account#sign-in-methods',
                // Missing in es-419: en-US's, never the key.
                "If this wasn't you, contact an admin of your workspace.",
            ].join('\n\n'),
        );
        expect(mail.html).toBe(
            [
                '<!doctype html>',
                '<html lang="es-419" dir="ltr"><body>',
                '<p>Se agregó el acceso con Google a tu cuenta de Socio en A&lt;b &amp; *c_d*.</p>',
                '<p>Alguien entró con una cuenta de Google que usa esta dirección, y Google la confirmó.</p>',
                '<p>Puedes quitarlo en Configuración → Cuenta:</p>',
                '<p><a href="A&lt;b &amp; *c_d*/settings/account#sign-in-methods">A&lt;b &amp; *c_d*/settings/account#sign-in-methods</a></p>',
                "<p>If this wasn't you, contact an admin of your workspace.</p>",
                '</body></html>',
                '',
            ].join('\n'),
        );
    });

    it('writes the code email in en-US with its value as it is in the text and escaped in the HTML', () => {
        const mail = render('en-US', {
            kind: 'socialCode',
            provider: 'apple',
            origin: NAME,
            code: '123456',
            minutes: 10,
        });
        expect(mail.subject).toBe('Your code to add Apple sign-in to Socio');
        expect(mail.text).toBe(
            [
                'Enter this code to add Apple sign-in to your Socio account at A<b & *c_d*:',
                '123 456',
                "It works for 10 minutes. If this wasn't you, ignore this email.",
            ].join('\n\n'),
        );
        expect(mail.html).toBe(
            [
                '<!doctype html>',
                '<html lang="en-US" dir="ltr"><body>',
                '<p>Enter this code to add Apple sign-in to your Socio account at A&lt;b &amp; *c_d*:</p>',
                '<p style="font-size:1.5em;font-weight:bold;letter-spacing:0.1em">123 456</p>',
                "<p>It works for 10 minutes. If this wasn't you, ignore this email.</p>",
                '</body></html>',
                '',
            ].join('\n'),
        );
    });

    it("escapes a link's address in the HTML, and keeps it whole in the text", () => {
        const url = `${ORIGIN}/sign-in-link?token=a&b=<c>`;
        const mail = render('en-US', { kind: 'signInLink', url, minutes: 15 });
        expect(mail.subject).toBe('Your Socio sign-in link');
        expect(mail.text).toBe(
            `Your Socio sign-in link (works once, for 15 minutes; ignore it if you didn't ask for it):\n\n${url}`,
        );
        expect(mail.html).toContain(
            '<p><a href="http://localhost:4310/sign-in-link?token=a&amp;b=&lt;c&gt;">http://localhost:4310/sign-in-link?token=a&amp;b=&lt;c&gt;</a></p>',
        );
    });

    it('falls back to en-US for a missing key, and for a locale without the namespace', () => {
        const reset = render('es-419', { kind: 'passwordReset', url: 'https://example.test/r' });
        expect(reset.subject).toBe('Restablece tu contraseña de Socio');
        expect(reset.text).toBe(
            [
                'Elige una contraseña nueva aquí (el enlace sirve por una hora):',
                'https://example.test/r',
                "If you didn't ask for this, ignore this email.",
            ].join('\n\n'),
        );
        const invite = render('es-419', { kind: 'appLink', url: 'https://example.test/a' });
        expect(invite.subject).toBe('Your workspace in the Socio app');
        expect(render('pt-BR', { kind: 'verifyEmail', url: 'https://example.test/v' }).subject).toBe(
            'Confirm your Socio email',
        );
        for (const mail of [reset, invite]) {
            expect(`${mail.subject}${mail.text}${mail.html}`).not.toMatch(/emails:|\w+\.\w+\.subject/);
        }
    });

    it('writes every kind in en-US without an empty or raw key', () => {
        const all: AccountMail[] = [
            { kind: 'signInLink', url: 'https://example.test/l', minutes: 1 },
            { kind: 'signInCode', code: 'ABCDEFGH', openUrl: 'https://example.test/c', minutes: 15 },
            { kind: 'appLink', url: 'https://example.test/a' },
            { kind: 'passwordReset', url: 'https://example.test/r' },
            { kind: 'verifyEmail', url: 'https://example.test/v' },
            { kind: 'invite', url: 'https://example.test/i' },
            { kind: 'socialLinked', provider: 'google', origin: ORIGIN },
            { kind: 'socialCode', provider: 'apple', origin: ORIGIN, code: '123456', minutes: 10 },
        ];
        for (const mail of all) {
            const out = render('en-US', mail);
            expect(out.subject).toMatch(/Socio/);
            expect(out.text.split('\n\n').every((part) => part.length > 0)).toBe(true);
            expect(out.text).not.toContain('emails:');
        }
        expect(render('en-US', all[0]!).text).toContain('works once, for 1 minute;');
        expect(render('en-US', all[1]!).text).toBe(
            [
                'Your Socio sign-in code: ABCD-EFGH',
                'Only type this into the Socio app on your own device. It works once, for 15 minutes.',
                'Open in the Socio app:',
                'https://example.test/c',
            ].join('\n\n'),
        );
    });
});

type Mail = { to: string; subject: string; text: string; html?: string };
type Seen = { status: number; body: unknown };

const b64 = (bytes: Buffer) => bytes.toString('base64url');
const challenge = () =>
    b64(
        createHash('sha256')
            .update(b64(randomBytes(32)))
            .digest(),
    );

describe('account email over the routes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'emails-i18n-'));
    const mails: Mail[] = [];
    const preferences = new Map<string, string>();
    /** Every lookup of a saved language, in order. */
    const lookups: string[] = [];
    let app: ReturnType<typeof createApp>;
    let provider: BetterAuthProvider;
    let dispose: () => Promise<void>;
    let db: DatabaseSync;

    const appUserId = (email: string) =>
        (db.prepare('SELECT appUserId FROM auth_user WHERE email = ?').get(email) as { appUserId: string }).appUserId;

    beforeAll(async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const path = join(dir, 'brain.sqlite');
        migrateDatabase(path, schemas, { backupDirectory: join(dir, 'backups') });
        const auth = authFromEnv(
            {
                AUTH_PROVIDER: 'betterauth',
                APP_ORIGIN: ORIGIN,
                SESSION_SECRET: 'emails-i18n-secret-0123456789abcd',
                AUTH_TRUST_PROXY: 'true',
                AUTH_APP_PREVIEW_LINKS: 'true',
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
        db = new DatabaseSync(path);
        for (const [email, name] of [
            ['ana@example.test', 'Ana'],
            ['bob@example.test', 'Bob'],
            ['cy@example.test', 'Cy'],
        ] as const) {
            await provider.createAccount({
                email,
                name,
                role: email === 'ana@example.test' ? 'admin' : 'member',
                password: PASSWORD,
            });
        }
        // Ana chose Spanish; Bob and Cy never chose a language.
        preferences.set(appUserId('ana@example.test'), 'es-419');
        provider.useServerText(
            createServerText({
                catalog: fixtureCatalog(),
                preference: (userId) => {
                    lookups.push(userId);
                    return preferences.get(userId);
                },
            }),
        );
        db.prepare(
            `INSERT INTO access_policy(id, version, policy, updatedAt, updatedBy) VALUES (1, 1, ?, ?, 'test')
             ON CONFLICT(id) DO UPDATE SET policy = excluded.policy, version = version + 1`,
        ).run(JSON.stringify({ emailLinks: true }), Date.now());
    });
    afterAll(async () => {
        db.close();
        provider.close();
        await dispose();
        rmSync(dir, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    let ip = 0;
    /** Each call from its own address, so no rate limit answers instead. */
    const call = (path: string, body: unknown, headers: Record<string, string> = {}) =>
        app.request(path, {
            method: 'POST',
            headers: {
                origin: ORIGIN,
                'content-type': 'application/json',
                'x-forwarded-for': `10.3.${Math.floor(++ip / 250)}.${ip % 250}`,
                ...headers,
            },
            body: JSON.stringify(body),
        });
    const seen = async (response: Response, drop: string[] = []): Promise<Seen> => {
        const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        for (const key of drop) {
            // A request id is new each time: only that it is there is the answer.
            body[key] = typeof body[key];
        }
        return { status: response.status, body };
    };
    const mailTo = async (to: string, since: number) => {
        await vi.waitFor(() => expect(mails.slice(since).some((mail) => mail.to === to)).toBe(true));
        return mails.slice(since).find((mail) => mail.to === to)!;
    };

    /** Each email-sending route a stranger can call, and its request body for an address. */
    const routes: { name: string; path: string; body: (email: string) => unknown; drop?: string[] }[] = [
        { name: 'a sign-in link', path: '/api/auth/sign-in-link', body: (email) => ({ email }) },
        {
            name: 'an email code for the app',
            path: '/api/auth/device/code',
            body: (email) => ({ email, challenge: challenge(), platform: 'ios', variant: 'preview' }),
            drop: ['requestId'],
        },
        {
            name: 'a password reset',
            path: '/api/auth/request-password-reset',
            body: (email) => ({ email, redirectTo: '/reset-password' }),
        },
    ];
    const asking: { name: string; headers: Record<string, string> }[] = [
        { name: 'no language', headers: {} },
        { name: 'Accept-Language', headers: { 'accept-language': 'es-MX,es;q=0.9' } },
        { name: 'the locale cookie', headers: { cookie: 'socio_locale=es-419' } },
    ];

    let accounts = 0;
    for (const route of routes) {
        for (const ask of asking) {
            it(`${route.name}, with ${ask.name}: the same answer for a missing account and one that has a saved language`, async () => {
                // An account of its own each time: links and codes share 3 per account per 15 minutes.
                const email = `k${++accounts}@example.test`;
                await provider.createAccount({ email, name: `K${accounts}`, role: 'member', password: PASSWORD });
                preferences.set(appUserId(email), 'es-419');
                const before = mails.length;
                const unknown = await seen(
                    await call(route.path, route.body('nobody@example.test'), ask.headers),
                    route.drop,
                );
                const known = await seen(await call(route.path, route.body(email), ask.headers), route.drop);
                expect(unknown.status).toBe(200);
                expect(known).toEqual(unknown);
                // The known one really got its email, in its saved language; the unknown one nothing.
                const mail = await mailTo(email, before);
                expect(mail.subject).toMatch(/^(Tu|Restablece) /);
                expect(mails.slice(before).map((sent) => sent.to)).not.toContain('nobody@example.test');
            });
        }
    }

    it('looks the language up only once the answer is out, for links and codes', async () => {
        for (const route of routes.slice(0, 2)) {
            for (const email of ['nobody@example.test', 'cy@example.test']) {
                const before = mails.length;
                lookups.length = 0;
                const response = await call(route.path, route.body(email));
                // Nothing looked up while the answer was made, account or not.
                expect({ route: route.name, email, lookups: [...lookups] }).toEqual({
                    route: route.name,
                    email,
                    lookups: [],
                });
                expect(response.status).toBe(200);
                if (email === 'cy@example.test') {
                    await mailTo(email, before);
                    expect(lookups).toEqual([appUserId(email)]);
                }
            }
        }
    });

    it('a password reset looks the language up only once the answer is out', async () => {
        lookups.length = 0;
        await call('/api/auth/request-password-reset', { email: 'nobody@example.test', redirectTo: '/reset-password' });
        // No account: Better Auth sends nothing, so nothing is looked up.
        expect(lookups).toEqual([]);
        const before = mails.length;
        await call('/api/auth/request-password-reset', { email: 'cy@example.test', redirectTo: '/reset-password' });
        expect(lookups).toEqual([]);
        await mailTo('cy@example.test', before);
        expect(lookups).toEqual([appUserId('cy@example.test')]);
    });

    it('an address check: the same answer for a missing account and an unconfirmed one', async () => {
        const signUp = await call(
            '/api/auth/sign-up/email',
            { email: 'eve@example.test', password: PASSWORD, name: 'Eve' },
            { 'accept-language': 'es-419' },
        );
        expect(signUp.status).toBe(200);
        for (const ask of asking) {
            const before = mails.length;
            const unknown = await seen(
                await call('/api/auth/send-verification-email', { email: 'nobody@example.test' }, ask.headers),
            );
            const known = await seen(
                await call('/api/auth/send-verification-email', { email: 'eve@example.test' }, ask.headers),
            );
            expect(unknown).toEqual({ status: 200, body: { status: true } });
            expect(known).toEqual(unknown);
            await mailTo('eve@example.test', before);
        }
    });

    it('before there is a saved language: the request’s, negotiated as the web does, else en-US', async () => {
        let before = mails.length;
        await call(
            '/api/auth/sign-up/email',
            { email: 'fay@example.test', password: PASSWORD, name: 'Fay' },
            { 'accept-language': 'es-AR,es;q=0.9,en;q=0.5' },
        );
        const spanish = await mailTo('fay@example.test', before);
        expect(spanish.subject).toBe('Confirma tu correo de Socio');
        expect(spanish.text).toMatch(
            /^Confirma tu dirección de correo aquí:\n\nhttp:\/\/localhost:4310\/api\/auth\/verify-email\?token=\S+&callbackURL=%2F$/,
        );
        before = mails.length;
        await call(
            '/api/auth/sign-up/email',
            { email: 'gus@example.test', password: PASSWORD, name: 'Gus' },
            { 'accept-language': 'fr-FR,fr;q=0.9' },
        );
        const english = await mailTo('gus@example.test', before);
        expect(english.subject).toBe('Confirm your Socio email');
        // The HTML part carries the link escaped.
        expect(english.html).toMatch(
            /<a href="http:\/\/localhost:4310\/api\/auth\/verify-email\?token=[^"&]+&amp;callbackURL=%2F">/,
        );
    });

    it('a saved language wins over the request’s; a reset missing a word gets en-US’s', async () => {
        const before = mails.length;
        await call(
            '/api/auth/request-password-reset',
            { email: 'ana@example.test', redirectTo: '/reset-password' },
            { 'accept-language': 'en-US' },
        );
        const mail = await mailTo('ana@example.test', before);
        expect(mail.subject).toBe('Restablece tu contraseña de Socio');
        expect(mail.text).toMatch(
            /^Elige una contraseña nueva aquí \(el enlace sirve por una hora\):\n\nhttp:\/\/localhost:4310\/reset-password\?token=[\w-]+\n\nIf you didn't ask for this, ignore this email\.$/,
        );
    });

    it('two recipients each get their own language', async () => {
        const before = mails.length;
        await call('/api/auth/sign-in-link', { email: 'ana@example.test' });
        await call('/api/auth/sign-in-link', { email: 'bob@example.test' });
        const ana = await mailTo('ana@example.test', before);
        const bob = await mailTo('bob@example.test', before);
        expect(ana.subject).toBe('Tu enlace para entrar a Socio');
        expect(ana.text).toMatch(
            /^Tu enlace para entrar a Socio \(sirve una vez, por 15 minutos\):\n\nhttp:\/\/localhost:4310\/sign-in-link\?token=\S+$/,
        );
        expect(bob.subject).toBe('Your Socio sign-in link');
        expect(bob.text).toMatch(
            /^Your Socio sign-in link \(works once, for 15 minutes; ignore it if you didn't ask for it\):\n\nhttp:\/\/localhost:4310\/sign-in-link\?token=\S+$/,
        );
        expect(bob.html).toContain('<html lang="en-US" dir="ltr">');
        expect(ana.html).toContain('<html lang="es-419" dir="ltr">');
    });

    it('an admin’s password link goes in the account’s language', async () => {
        const before = mails.length;
        const ana = provider.accounts().find((entry) => entry.email === 'ana@example.test')!;
        const link = await provider.passwordLink(ana.id);
        expect(link.emailed).toBe(true);
        const mail = mails.slice(before).find((sent) => sent.to === 'ana@example.test')!;
        expect(mail.subject).toBe('Tu cuenta de Socio');
        expect(mail.text).toBe(`Elige tu contraseña aquí (el enlace sirve por tres días):\n\n${link.url}`);
    });
});

it('the auth command line emails a password link in the account’s saved language', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'emails-i18n-cli-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'brain.sqlite');
    const env = {
        AUTH_PROVIDER: 'betterauth',
        APP_ORIGIN: ORIGIN,
        SESSION_SECRET: 'emails-i18n-secret-0123456789abcd',
        DATABASE_PATH: path,
        BACKUP_DIR: join(dir, 'backups'),
    };
    const mails: Mail[] = [];
    const options = { mailer: { send: async (message: Mail) => void mails.push(message) }, catalog: fixtureCatalog() };
    const run = (...args: string[]) => authCli(args, env, () => {}, options);
    await run('create-user', '--email', 'ana@example.test', '--name', 'Ana');
    await run('create-user', '--email', 'bob@example.test', '--name', 'Bob', '--role', 'member');
    const connection = openDatabase(path);
    const workspace = new WorkspaceStore(connection, workspaceStoreParts);
    const userId = (
        connection.prepare('SELECT appUserId FROM auth_user WHERE email = ?').get('ana@example.test') as {
            appUserId: string;
        }
    ).appUserId;
    workspace.setPreferences(userId, { locale: 'es-419' });
    workspace.close();
    if (connection.isOpen) {
        connection.close();
    }
    mails.length = 0;
    await run('password-link', '--email', 'ana@example.test');
    await run('password-link', '--email', 'bob@example.test');
    expect(mails.map((mail) => [mail.to, mail.subject])).toEqual([
        ['ana@example.test', 'Tu cuenta de Socio'],
        ['bob@example.test', 'Your Socio account'],
    ]);
});
