// Notifications in the recipient's language: the server's text helper
// (`createServerText`), each channel's escaping, the push payload's size, a
// missing translation, two recipients of one event, and the pseudo-locale.
import { createECDH, randomBytes, type ECDH } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Message } from '@ag-ui/client';
import ece from 'http_ece';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flatten, pluralForm } from '@socio/i18n/keys';
import type { PushPayload } from '@socio/shared/notifications';
import type { Conversation, Dot, User } from '@socio/shared/types';

import type { CodingParts } from '../src/server/coding/parts.js';
import { CodingReports } from '../src/server/coding/report.js';
import { serverText } from '../src/server/composition/i18n.js';
import { loadI18nCatalog } from '../src/server/i18n/catalog.js';
import type { ServerKey, ServerTextShape } from '../src/server/i18n/contract.js';
import { createServerText } from '../src/server/i18n/server-text.js';
import type { RenderedNotification } from '../src/server/notifications/contract.js';
import { clipGraphemes, fitPushPayload, PUSH_PAYLOAD_BYTES } from '../src/server/notifications/fit.js';
import { makeNotificationService } from '../src/server/notifications/layer.js';
import { RoomNotices, type RoomNoticesOptions } from '../src/server/rooms/notices.js';
import type { TelegramLink } from '../src/server/telegram/contract.js';
import { telegramNotificationChannel } from '../src/server/telegram/telegram-notify.js';
import type { FinishedRun } from '../src/server/turns/contract.js';

import { WorkspaceStore } from './helpers/stores.js';
import { testDatabase } from './helpers/test-database.js';

const ORIGIN = 'https://brain.example';
const SECRET = 'notifications-i18n-test-secret-0123456789abcdef';
/** Every character a channel might parse as markup: HTML's, and Telegram's Markdown's. */
const NAME = 'A<b & *c_d*';
const USERS: User[] = [
    { id: 'alice', name: 'Alice', role: 'admin' },
    { id: 'bob', name: 'Bob', role: 'member' },
];

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
    for (const step of cleanup.splice(0).reverse()) {
        await step();
    }
    vi.restoreAllMocks();
});

const ENGLISH = JSON.parse(readFileSync('packages/i18n/locales/en-US/notifications.json', 'utf8'));
const COMMON = JSON.parse(readFileSync('packages/i18n/locales/en-US/common.json', 'utf8'));

/** Latin American Spanish, without `test.message` and `coding.noSummary`: those fall back to en-US. */
const SPANISH = {
    titled: '{{from}}: {{title}}',
    private: { title: '{{from}} te necesita', body: 'Abre $t(common:product) para ver por qué.' },
    test: { title: 'Notificación de prueba' },
    room: {
        someone: 'Alguien',
        socio: 'El socio',
        open: 'Abre la sala para leerlo.',
        report: { title: '{{socio}} informó sobre un trabajo', open: 'Abre la sala para leer el informe.' },
        turn: { title: '{{socio}} te respondió', failedTitle: '{{socio}} no pudo terminar' },
        invite: { title: '{{person}} te invitó', message: 'Únete a la sala «{{room}}» para leer y escribir en ella.' },
    },
    coding: {
        finished: 'Prompt de código terminado',
        ended: 'Prompt de código terminado antes de tiempo',
        message: '{{repository}}: {{summary}}',
    },
};
/**
 * Brazilian Portuguese with only the success titles: a failure must never
 * borrow them (it falls back to en-US's failure words).
 */
const PORTUGUESE = {
    room: { report: { title: '{{socio}} relatou um trabalho' }, turn: { title: '{{socio}} respondeu a você' } },
    coding: { finished: 'Prompt de código concluído' },
};

/**
 * A catalog over these dictionaries, built in memory as the server builds
 * its own, with every locale offered (as one past the coverage gate is,
 * its essential namespaces complete);
 * `file` counts the reads.
 */
function fixtureCatalog(options: { offered?: boolean } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'socio-notifications-i18n-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const write = (locale: string, ns: string, body: unknown) => {
        mkdirSync(join(dir, locale), { recursive: true });
        writeFileSync(join(dir, locale, `${ns}.json`), JSON.stringify(body));
    };
    write('en-US', 'notifications', ENGLISH);
    write('en-US', 'common', COMMON);
    write('es-419', 'notifications', SPANISH);
    write('pt-BR', 'notifications', PORTUGUESE);
    const loaded = loadI18nCatalog({
        buildDir: join(dir, 'no-build'),
        sourceDir: dir,
        preferSources: true,
        release: 't',
    });
    const manifest = loaded.manifest();
    const everyOffered = {
        ...manifest,
        locales: Object.fromEntries(
            Object.entries(manifest.locales).map(([tag, entry]) => [
                tag,
                { ...entry, coverage: 1, missingEssential: 0 },
            ]),
        ),
    };
    return {
        manifest: () => (options.offered === false ? manifest : everyOffered),
        file: vi.fn(loaded.file),
    };
}

/** A push service on loopback that keeps each push's body. */
async function fakePushService() {
    const bodies: Buffer[] = [];
    const server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => {
            bodies.push(Buffer.concat(chunks));
            response.writeHead(201).end();
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => new Promise((resolve) => server.close(resolve)));
    return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, bodies };
}

function browserKeys() {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const auth = randomBytes(16);
    return {
        ecdh,
        auth,
        keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') },
    };
}

const decrypt = (body: Buffer, ecdh: ECDH, auth: Buffer) =>
    JSON.parse(
        ece
            .decrypt(body, { version: 'aes128gcm', privateKey: ecdh, authSecret: auth.toString('base64url') })
            .toString(),
    ) as PushPayload;

/**
 * The push relay's message to APNs for a push (apps/push-relay's
 * `messageFor`, iOS, the longest): the ciphertext in base64url, with a
 * registration id of the longest kind. APNs takes 4096 bytes at most.
 */
const apnsMessageBytes = (ciphertext: Buffer) =>
    Buffer.byteLength(
        JSON.stringify({
            aps: { alert: { title: 'Socio', body: 'Open the app' }, 'mutable-content': 1, sound: 'default' },
            s: 'x'.repeat(64),
            p: ciphertext.toString('base64url'),
        }),
    );

/**
 * Notifications over a workspace, writing with `text` (made from the
 * workspace's preferences), with a fake channel that records what it was
 * asked to send.
 */
function setup(makeText: (preference: (userId: string) => string | null | undefined) => ServerTextShape) {
    const db = testDatabase();
    const workspace = new WorkspaceStore(db);
    cleanup.push(() => workspace.close());
    for (const user of USERS) {
        workspace.recordUser(user);
    }
    const text = makeText((userId) => workspace.preferences(userId).locale);
    const notifications = makeNotificationService({
        db,
        secret: { legacy: SECRET },
        web: {
            read: async () => {
                throw new Error('No reads here.');
            },
        },
        log: () => {},
        text,
        workspace: {
            preferences: (userId) => workspace.preferences(userId),
            isDeactivated: () => false,
            dot: (id) => workspace.dot(id),
        },
        config: { appOrigin: ORIGIN, push: { hosts: ['127.0.0.1'], allowHttp: true } },
    });
    const sent: (RenderedNotification & { userId: string })[] = [];
    notifications.register({
        id: 'fake',
        label: 'Fake',
        targets: () => [{ id: 'device', label: 'Device' }],
        send: async (userId, _target, notification) => {
            sent.push({ userId, ...notification });
            return { outcome: 'sent' };
        },
    });
    const only = (channels: Record<string, boolean>) => {
        for (const user of USERS) {
            workspace.setPreferences(user.id, {
                notifications: Object.fromEntries(
                    ['push', 'telegram', 'fake'].map((id) => [id, { enabled: !!channels[id], content: 'message' }]),
                ),
            });
        }
    };
    only({ fake: true });
    const dot: Dot = { ...workspace.dots()[0]!, name: NAME };
    const room = { id: 'room-1', kind: 'room', title: NAME, dotId: dot.id } as Conversation;
    /** The room's notices for Alice and Bob, both members at "everything". */
    const rooms = (reply?: string) =>
        new RoomNotices({
            notices: {
                level: async () => 'all',
                claim: async () => true,
                pending: async () => [],
            } as unknown as RoomNoticesOptions['notices'],
            members: {
                list: async () => USERS.map((user) => ({ userId: user.id, status: 'active' })),
            } as unknown as RoomNoticesOptions['members'],
            socios: { list: async () => [] } as unknown as RoomNoticesOptions['socios'],
            workspace: {
                thread: (id) => (id === room.id ? room : undefined),
                dot: (id) => (id === dot.id ? dot : undefined),
                users: () => USERS,
                isDeactivated: () => false,
                preferences: (userId) => workspace.preferences(userId),
                allows: () => true,
            },
            runner: {
                messages: async () =>
                    reply === undefined ? [] : [{ id: 'reply-1', role: 'assistant', content: reply } as Message],
            },
            notifications,
            queued: async () => new Set(),
            log: () => {},
        });
    /** A turn Alice started in the room, that ended with a report (a long job's news). */
    const report = (notices: RoomNotices) =>
        notices.runFinished(room.id, 'finished', {
            runId: 'run-1',
            startedAt: 0,
            finishedAt: 1,
            trace: {
                trigger: { kind: 'person', id: 'alice' },
                news: true,
                messages: [{ id: 'reply-1', author: { kind: 'socio' } }],
            },
        } as unknown as FinishedRun);
    /** A turn Alice started in the room that answered her (or failed): Bob, at "everything", hears of it too. */
    const turn = (notices: RoomNotices, status: 'finished' | 'failed') =>
        notices.runFinished(room.id, status, {
            runId: `run-${status}`,
            startedAt: 0,
            finishedAt: 1,
            trace: { trigger: { kind: 'person', id: 'alice' }, messages: [] },
        } as unknown as FinishedRun);
    /** A coding prompt of Bob's that ended where it can't report in a chat: a notification instead. */
    const coding = async (state: 'done' | 'failed', summary: string) => {
        const reports = new CodingReports({
            host: { draining: () => false, log: () => {}, telegram: () => undefined },
            workspace: {
                dot: () => dot,
                thread: () => undefined,
                telegram: { threadInfo: async () => undefined },
            },
            settings: { settings: () => ({ paused: false }) },
            config: {},
            notifications: { notify: notifications.notify.bind(notifications) },
            runner: { onRunFinished: () => {}, activeRunId: () => undefined },
        } as unknown as CodingParts);
        await reports.report(
            { personId: 'bob', socioId: dot.id, threadId: 'chat-1', repository: 'acme/app' } as never,
            { id: `run-${state}`, state, summary } as never,
            async () => true,
        );
    };
    return { workspace, notifications, text, sent, only, dot, room, rooms, report, turn, coding };
}

describe('the server’s text helper', () => {
    it('writes in the person’s saved language, else the workspace’s, else en-US, among the offered ones', () => {
        const catalog = fixtureCatalog();
        const preferences: Record<string, string | null> = {
            ana: 'es-419',
            pedro: 'pt-BR',
            pseudo: 'en-XA',
            none: null,
            unknown: 'xx-YY',
        };
        const text = createServerText({ catalog, preference: (userId) => preferences[userId] });
        expect(['ana', 'pedro', 'pseudo', 'none', 'unknown'].map((id) => text.localeFor(id))).toEqual([
            'es-419',
            'pt-BR',
            'en-XA',
            'en-US',
            'en-US',
        ]);
        const withDefault = createServerText({
            catalog,
            preference: (userId) => preferences[userId],
            workspaceLocale: () => 'pt-BR',
        });
        expect(withDefault.localeFor('none')).toBe('pt-BR');
        expect(withDefault.localeFor('unknown')).toBe('pt-BR');
        expect(withDefault.localeFor('ana')).toBe('es-419');
        // A locale under the coverage gate isn't offered: en-US, as on the web.
        const gated = createServerText({
            catalog: fixtureCatalog({ offered: false }),
            preference: () => 'es-419',
        });
        expect(gated.localeFor('ana')).toBe('en-US');
        expect(gated.tFor('ana', 'plain')('notifications:test.title')).toBe('Test notification');
    });

    it('falls back to en-US key by key, silently, and never returns a raw key', () => {
        const lines: string[] = [];
        const text = createServerText({
            catalog: fixtureCatalog(),
            preference: () => 'es-US',
            log: (l) => lines.push(l),
        });
        // es-US has no file at all: es-419's words, then en-US's.
        const t = text.tFor('ana', 'plain');
        expect(t('notifications:test.title')).toBe('Notificación de prueba');
        expect(t('notifications:test.message')).toBe('This is a test from Socio.');
        expect(t('notifications:coding.noSummary')).toBe('See the session.');
        expect(t('notifications:room.turn.failedTitle', { socio: 'Ada' })).toBe('Ada no pudo terminar');
        // pt-BR has a few keys: everything else is en-US's.
        expect(text.t('pt-BR', 'notifications:room.report.title', { socio: 'Ada' })).toBe('Ada relatou um trabalho');
        expect(text.t('pt-BR', 'notifications:room.turn.title', { socio: 'Ada' })).toBe('Ada respondeu a você');
        expect(text.t('pt-BR', 'notifications:room.open')).toBe('Open the room to read it.');
        expect(lines).toEqual([]);
        // A key no dictionary has (a broken build): nothing, said once.
        const missing = 'notifications:room.gone' as ServerKey;
        expect(text.t('es-419', missing)).toBe('');
        expect(text.t('en-US', missing)).toBe('');
        expect(lines).toEqual([
            "i18n: the server's dictionaries have no notifications:room.gone; sent an empty string.",
        ]);
    });

    it('escapes for HTML only when asked, and never reads a value as a template', () => {
        const text = createServerText({ catalog: fixtureCatalog(), preference: () => null });
        const values = { from: NAME, title: '$t(common:product) {{from}}' };
        expect(text.t('en-US', 'notifications:titled', values, 'plain')).toBe(`${NAME}: $t(common:product) {{from}}`);
        expect(text.t('en-US', 'notifications:titled', values)).toBe('A&lt;b &amp; *c_d*: $t(common:product) {{from}}');
        expect(text.t('es-419', 'notifications:room.invite.message', { room: NAME }, 'plain')).toBe(
            `Únete a la sala «${NAME}» para leer y escribir en ella.`,
        );
    });

    it('reads each locale’s dictionaries once', () => {
        const catalog = fixtureCatalog();
        const text = createServerText({ catalog, preference: () => 'es-419' });
        text.tFor('ana')('notifications:test.title');
        const reads = catalog.file.mock.calls.length;
        expect(reads).toBeGreaterThan(0);
        for (let i = 0; i < 5; i++) {
            text.tFor('ana', 'plain')('notifications:room.open');
            text.t('es-419', 'notifications:test.message');
        }
        expect(catalog.file.mock.calls.length).toBe(reads);
        text.t('pt-BR', 'notifications:test.title');
        expect(catalog.file.mock.calls.length).toBeGreaterThan(reads);
    });
});

describe('notifications in the recipient’s language', () => {
    it('tells two members of one report each in their own language', async () => {
        const f = setup((preference) => createServerText({ catalog: fixtureCatalog(), preference }));
        f.workspace.setPreferences('alice', { locale: 'en-US' });
        f.workspace.setPreferences('bob', { locale: 'es-419' });
        await f.report(f.rooms());
        expect(f.sent.map(({ userId, title, body }) => ({ userId, title, body }))).toEqual([
            { userId: 'alice', title: `${NAME}: ${NAME} reported on a job`, body: 'Open the room to read the report.' },
            {
                userId: 'bob',
                title: `${NAME}: ${NAME} informó sobre un trabajo`,
                body: 'Abre la sala para leer el informe.',
            },
        ]);
        // The record keeps what each was sent.
        const rows = f.workspace.db.prepare('SELECT userId, title, message FROM notifications ORDER BY userId').all();
        expect(rows.map((row) => ({ ...row }))).toEqual([
            { userId: 'alice', title: `${NAME} reported on a job`, message: 'Open the room to read the report.' },
            { userId: 'bob', title: `${NAME} informó sobre un trabajo`, message: 'Abre la sala para leer el informe.' },
        ]);
    });

    it('sends en-US words where the recipient’s locale lacks them, never the key', async () => {
        const f = setup((preference) => createServerText({ catalog: fixtureCatalog(), preference }));
        f.workspace.setPreferences('bob', { locale: 'es-419' });
        await f.notifications.test('bob');
        await f.coding('done', '');
        await f.coding('failed', 'Tests fail.');
        expect(f.sent.map(({ title, body }) => ({ title, body }))).toEqual([
            // es-419 has the title, not the message.
            { title: 'Socio: Notificación de prueba', body: 'This is a test from Socio.' },
            // …nor the coding prompt's "See the session.".
            { title: `${NAME}: Prompt de código terminado`, body: 'acme/app: See the session.' },
            { title: `${NAME}: Prompt de código terminado antes de tiempo`, body: 'acme/app: Tests fail.' },
        ]);
        expect(JSON.stringify(f.sent)).not.toMatch(/notifications:|coding\.|test\.message/);
    });

    it('never tells of a failure with a success’s words when only the success is translated', async () => {
        const f = setup((preference) => createServerText({ catalog: fixtureCatalog(), preference }));
        for (const user of USERS) {
            f.workspace.setPreferences(user.id, { locale: 'pt-BR' });
        }
        await f.turn(f.rooms(), 'finished');
        await f.turn(f.rooms(), 'failed');
        await f.coding('done', 'Pronto.');
        await f.coding('failed', 'Falhou.');
        expect(f.sent.filter((sent) => sent.userId === 'alice').map(({ title }) => title)).toEqual([
            `${NAME}: ${NAME} respondeu a você`,
            `${NAME}: ${NAME} couldn’t finish`,
        ]);
        expect(f.sent.filter((sent) => sent.userId === 'bob').map(({ title }) => title)).toEqual([
            `${NAME}: ${NAME} answered Alice`,
            `${NAME}: Prompt de código concluído`,
            `${NAME}: Coding prompt ended`,
        ]);
    });

    it('writes plain text on every channel: push, Telegram and the in-app notice show a name as it is', async () => {
        const f = setup((preference) => createServerText({ catalog: fixtureCatalog(), preference }));
        f.only({ push: true, telegram: true });
        const push = await fakePushService();
        const browser = browserKeys();
        await f.notifications.push.subscribe('alice', {
            endpoint: `${push.base}/push/alice`,
            ...browser.keys,
            device: 'Firefox',
        });
        const telegram: { to: string; text: string }[] = [];
        f.notifications.register(
            telegramNotificationChannel({
                telegram: {
                    status: 'online',
                    sendDirect: async (to: string, text: string) => {
                        telegram.push({ to, text });
                        return 1;
                    },
                    sendPhotoDirect: async () => undefined,
                },
                workspace: {
                    telegram: {
                        linkFor: async (userId: string) =>
                            ({ telegramUserId: `tg-${userId}`, linkedAt: 1 }) as TelegramLink,
                    },
                },
            }),
        );
        const reply = `Totals for ${NAME}: 3 < 4 & 5 > 2.`;
        await f.report(f.rooms(reply));

        const title = `${NAME}: ${NAME} reported on a job`;
        expect(push.bodies).toHaveLength(1);
        const payload = decrypt(push.bodies[0]!, browser.ecdh, browser.auth);
        expect(payload.title).toBe(title);
        expect(payload.body).toBe(reply);
        expect(telegram).toEqual([
            { to: 'tg-alice', text: `${title}\n${reply}\n\n${ORIGIN}/chats/room-1` },
            { to: 'tg-bob', text: `${title}\n${reply}\n\n${ORIGIN}/chats/room-1` },
        ]);

        // In the app (Bob is using it elsewhere): the same words, unescaped;
        // React shows them as text.
        f.workspace.setPreferences('bob', { locale: 'es-419' });
        f.notifications.presence.tab('bob', 'tab-bbbbbbbb', '/spaces', Date.now());
        await f.rooms().invited(f.room.id, 'alice', 'bob', 1);
        expect((await f.notifications.inApp('bob')).map(({ title, body }) => ({ title, body }))).toEqual([
            { title: `${NAME}: Alice te invitó`, body: `Únete a la sala «${NAME}» para leer y escribir en ella.` },
        ]);
        expect(telegram).toHaveLength(2);
    });

    it('cuts a push that would be too big for a phone by whole graphemes, with an ellipsis', async () => {
        const f = setup((preference) => createServerText({ catalog: fixtureCatalog(), preference }));
        f.only({ push: true });
        const push = await fakePushService();
        const browser = browserKeys();
        await f.notifications.push.subscribe('alice', {
            endpoint: `${push.base}/push/alice`,
            ...browser.keys,
            device: 'Firefox',
        });
        // Accented text (two bytes a letter) and emoji (four), longer than
        // notify_user lets a socio write (500 characters): the service cuts
        // whatever reaches it.
        const spanish = 'La sesión de programación terminó con éxito 🎉 y dejó cambios en varios archivos. '.repeat(60);
        await f.notifications.notify({
            userId: 'alice',
            dot: { id: f.dot.id, name: f.dot.name },
            threadId: 'chat-1',
            trigger: 'chat',
            causeId: null,
            title: 'Informe de la migración',
            message: spanish,
        });
        const ciphertext = push.bodies[0]!;
        const payload = decrypt(ciphertext, browser.ecdh, browser.auth);
        expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThanOrEqual(PUSH_PAYLOAD_BYTES);
        expect(apnsMessageBytes(ciphertext)).toBeLessThanOrEqual(4096);
        expect(payload.title).toBe(`${NAME}: Informe de la migración`);
        expect(payload.body.endsWith('…')).toBe(true);
        expect(payload.body.length).toBeGreaterThan(1000);
        expect(spanish.startsWith(payload.body.slice(0, -1))).toBe(true);
    });
});

describe('fitting a push', () => {
    const graphemes = (text: string) =>
        Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), (part) => part.segment);
    const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    const base: PushPayload = { kind: 'message', title: 'Ada: Informe', body: '', link: '/chats/t1', tag: 't1' };
    const bytes = (payload: PushPayload) => Buffer.byteLength(JSON.stringify(payload));

    it('leaves a payload that fits as it is', () => {
        const payload = { ...base, body: 'Corto.' };
        expect(fitPushPayload(payload)).toBe(payload);
    });

    it('cuts long Spanish text within the budget, at a grapheme, with "…"', () => {
        const body = 'Información pública sobre la migración: ñandú, pingüino, acción. '.repeat(100);
        const fitted = fitPushPayload({ ...base, body });
        expect(bytes(fitted)).toBeLessThanOrEqual(PUSH_PAYLOAD_BYTES);
        expect(bytes(fitted)).toBeGreaterThan(PUSH_PAYLOAD_BYTES - 16);
        expect(fitted.title).toBe(base.title);
        expect(fitted.body.endsWith('…')).toBe(true);
        expect(body.startsWith(fitted.body.slice(0, -1))).toBe(true);
    });

    it('never splits an emoji, a surrogate pair or a combining sequence', () => {
        // A family emoji (ZWJ sequence), a flag, a skin tone, and letters with
        // combining accents (e + U+0301, a + U+0308 + U+0304).
        const unit = '👩‍👩‍👧‍👦🇲🇽👍🏽éǟx';
        const body = unit.repeat(400);
        for (const max of [PUSH_PAYLOAD_BYTES, 1000, 333, 120]) {
            const fitted = fitPushPayload({ ...base, body }, max);
            expect(bytes(fitted)).toBeLessThanOrEqual(max);
            expect(fitted.body).not.toMatch(loneSurrogate);
            const kept = graphemes(fitted.body.slice(0, -1));
            expect(kept).toEqual(graphemes(body).slice(0, kept.length));
        }
    });

    it('cuts the title too when the body alone isn’t enough', () => {
        const title = 'Título larguísimo con acentos: '.repeat(200);
        const fitted = fitPushPayload({ ...base, title, body: 'Mensaje.' });
        expect(bytes(fitted)).toBeLessThanOrEqual(PUSH_PAYLOAD_BYTES);
        expect(fitted.body).toBe('…');
        expect(fitted.title.endsWith('…')).toBe(true);
        expect(title.startsWith(fitted.title.slice(0, -1))).toBe(true);
    });

    it('clips to whole graphemes against any test', () => {
        expect(clipGraphemes('abc', () => true)).toBe('abc');
        expect(clipGraphemes('ééé', (text) => text.length <= 4)).toBe('é…');
        expect(clipGraphemes('👍🏽👍🏽', (text) => text.length <= 3)).toBe('…');
        expect(clipGraphemes('one two', (text) => text.length <= 5)).toBe('one…');
    });
});

describe('the pseudo-locale', () => {
    /** A string en-XA wrote (pseudo.ts): bracketed, so English left in code shows up. */
    const PSEUDO = /^\[[\s\S]*\]$/;

    it('has every notifications string, as the build makes it', () => {
        const t = serverText(() => 'en-XA').tFor('anyone', 'plain');
        const keys = [...new Set([...flatten(ENGLISH).keys()].map((key) => pluralForm(key)?.base ?? key))];
        for (const key of keys) {
            const values = {
                ...{ from: 'F', title: 'T', person: 'P', socio: 'S', room: 'R', repository: 'r', summary: 's' },
                // The app's notices' plurals and lists (tests/app-notices-i18n.test.ts covers them in full).
                ...{ count: 2, releases: ['v1'], issues: ['CB-1'], volumes: ['v'], size: 1, done: 1, total: 2 },
            };
            const written = t(`notifications:${key}` as ServerKey, values);
            expect(written, key).toMatch(PSEUDO);
        }
    });

    it('leaves no English in what notifications, rooms and coding write', async () => {
        const f = setup((preference) => serverText(preference));
        for (const user of USERS) {
            f.workspace.setPreferences(user.id, { locale: 'en-XA' });
        }
        await f.notifications.test('alice');
        await f.report(f.rooms());
        await f.turn(f.rooms(), 'finished');
        await f.turn(f.rooms(), 'failed');
        await f.rooms().invited(f.room.id, 'alice', 'bob', 1);
        await f.rooms().invited(f.room.id, 'nobody', 'bob', 2);
        await f.coding('done', '');
        await f.coding('failed', '');
        f.workspace.setPreferences('alice', {
            notifications: { fake: { enabled: true, content: 'private' } },
        });
        await f.notifications.test('alice');
        expect(f.sent.length).toBe(11);
        for (const { title, body } of f.sent) {
            expect(title, title).toMatch(PSEUDO);
            expect(body, body).toMatch(PSEUDO);
        }
    });
});
