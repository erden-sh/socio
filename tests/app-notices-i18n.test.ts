// Notices from the app itself (`notifyFromApp`, `queueFromApp`) in each
// recipient's language: every builder's words write the English it
// carries, every new key has en-US and en-XA words, each delivery path
// writes the recipient's language (and the reader's, for a stored in-app
// notice), a missing translation falls back to en-US, a name arrives as it
// is on every channel, and notices kept before (no words, or words this
// build can't read) still show. Also the channel notes' codes.
import { createECDH, randomBytes, type ECDH } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import ece from 'http_ece';
import { afterEach, describe, expect, it } from 'vitest';

import { flatten, pluralForm } from '@socio/i18n/keys';
import type { AppNoticeWords, PushPayload } from '@socio/shared/notifications';
import { pluginJobView } from '@socio/shared/plugins/plugin-jobs';
import type { User } from '@socio/shared/types';

import { repairGaveUpNotice } from '../src/server/apps/health.js';
import { policyChangedNotice, policyLockedNotice } from '../src/server/auth/access-policy.js';
import { deviceSignInNotice, ownerNotice } from '../src/server/auth/owner-notice.js';
import { checkpointNotice, CopyAlerts } from '../src/server/backup/copy-alerts.js';
import { drillFailedNotice } from '../src/server/backup/layer.js';
import { observePluginGaps } from '../src/server/backup/plugin-gaps.js';
import { observeSnapshotNotices } from '../src/server/backup/plugin-snapshots.js';
import { cloudRevokedNotice } from '../src/server/cloud/service.js';
import { serverText } from '../src/server/composition/i18n.js';
import { startFailureNotice } from '../src/server/computers/start-failures.js';
import { loadI18nCatalog } from '../src/server/i18n/catalog.js';
import type { ServerKey, ServerT, ServerTextShape } from '../src/server/i18n/contract.js';
import { createServerText } from '../src/server/i18n/server-text.js';
import { mentionNotice } from '../src/server/issues/mentions.js';
import { matchedNotice } from '../src/server/issues/subscriptions.js';
import type { RenderedNotification } from '../src/server/notifications/contract.js';
import { makeNotificationService } from '../src/server/notifications/layer.js';
import { writeWords } from '../src/server/notifications/words.js';
import { pluginJobNotice } from '../src/server/plugins/jobs.js';
import { autoUpdateStoppedNotice, notRunningNotice, rolledBackNotice } from '../src/server/plugins/rollbacks.js';
import type { TelegramLink } from '../src/server/telegram/contract.js';
import { telegramNotificationChannel } from '../src/server/telegram/telegram-notify.js';
import { availableNotice, staleNotice } from '../src/server/updates/service.js';
import { secretFlagNotice } from '../src/server/workspace-secrets/read-flags.js';

import { WorkspaceStore } from './helpers/stores.js';
import { testDatabase } from './helpers/test-database.js';

const ORIGIN = 'https://brain.example';
const SECRET = 'app-notices-i18n-test-secret-0123456789abcdef';
/** Every character a channel might parse as markup: HTML's, and Telegram's Markdown's. */
const NAME = 'A<b & *c_d*';
const USERS: User[] = [
    { id: 'alice', name: 'Alice', role: 'admin' },
    { id: 'bob', name: 'Bob', role: 'admin' },
];
/** A string en-XA wrote (pseudo.ts): bracketed, so English left in code shows up. */
const PSEUDO = /^\[[\s\S]*\]$/;

const ENGLISH = JSON.parse(readFileSync('packages/i18n/locales/en-US/notifications.json', 'utf8'));
const COMMON = JSON.parse(readFileSync('packages/i18n/locales/en-US/common.json', 'utf8'));

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
    for (const step of cleanup.splice(0).reverse()) {
        await step();
    }
});

const english = serverText(() => null).tFor('anyone', 'plain');
const pseudo = serverText(() => 'en-XA').tFor('anyone', 'plain');

const HOUR = 3_600_000;
const plugin = (state: 'failing' | 'stale' | 'ok' | 'not_backed_up', extra: object = {}) => ({
    id: 'wiki',
    name: NAME,
    state,
    declared: state !== 'not_backed_up',
    volumes: ['data', 'uploads'],
    ...extra,
});

/** A plugin job (socio-157) at `T0` with `patch`: its code is `NAME`, to check it goes through as is. */
const job = (id: string, patch: object = {}) =>
    pluginJobView(
        {
            job: id,
            everySeconds: 900,
            lastReportAt: 1_800_000_000_000,
            lastSuccessAt: null,
            lastFailureAt: 1_800_000_000_000,
            streak: 3,
            failingSince: 1_800_000_000_000,
            code: 'unauthorized',
            reason: null,
            ...patch,
        },
        1_800_000_000_000,
    );
const JOB_PLUGIN = { id: 'lab-events', name: NAME };

/** Plugin job notices (socio-157): each kind, one and several jobs, and the reminders. */
function jobNotices() {
    const one = [job('notion-sync')];
    const two = [job('notion-sync'), job('highlevel-sync', { code: 'timeout' })];
    return [
        pluginJobNotice(JOB_PLUGIN, 'failing', false, one),
        pluginJobNotice(JOB_PLUGIN, 'failing', true, two),
        pluginJobNotice(JOB_PLUGIN, 'stale', false, [], one),
        pluginJobNotice(JOB_PLUGIN, 'stale', true, [], two),
        pluginJobNotice(JOB_PLUGIN, 'both', false, one, [job('highlevel-sync')]),
        pluginJobNotice(JOB_PLUGIN, 'recovered', false),
    ];
}

/** Every builder's notices, over the cases each can write. */
function everyNotice(): { label: string; title: string; message: string; words: AppNoticeWords }[] {
    const copy = new CopyAlerts();
    const t0 = 1_800_000_000_000;
    const copyNotices = [
        copy.observe({ behind: true, level: 'warning', lagMs: 12 * 60_000 }, t0),
        copy.observe({ behind: true, level: 'critical', lagMs: 3 * HOUR, walBytes: 1500 * 1024 * 1024 }, t0 + 1),
        copy.observe({ behind: true, level: 'critical', lagMs: 60_000, walBytes: 3 * 1024 * 1024 }, t0 + 2 * HOUR),
        copy.observe({ behind: true, level: 'warning', lagMs: 60_000 }, t0 + 3 * HOUR),
        copy.observe({ behind: false, level: 'ok', lagMs: 0, walBytes: 0 }, t0 + 4 * HOUR),
    ];
    const gaps = observePluginGaps([plugin('not_backed_up') as never], {}, t0).notices;
    const reminder = observePluginGaps(
        [plugin('not_backed_up') as never],
        { wiki: { flaggedAt: 0, notifiedAt: 0 } } as never,
        t0,
    ).notices;
    const snapshots = observeSnapshotNotices(
        [
            plugin('failing', { lastError: 'the plugin timed out.', lastSuccessAt: Date.UTC(2026, 11, 1, 14, 30) }),
            { ...plugin('failing'), id: 'chat' },
            { ...plugin('stale', { lastSuccessAt: Date.UTC(2026, 11, 1) }), id: 'files' },
            { ...plugin('ok'), id: 'board' },
        ] as never,
        { board: { noticed: { state: 'failing', at: 0 } } } as never,
        t0,
    );
    const list = [
        ...['transferred', 'replaced'].flatMap((how) => [
            {
                label: `owner ${how}`,
                ...ownerNotice({ to: { userId: 'b', name: NAME }, from: { userId: 'a', name: 'Ada' }, how } as never),
            },
            {
                label: `owner ${how}, no from`,
                ...ownerNotice({ to: { userId: 'b', name: NAME }, from: null, how } as never),
            },
        ]),
        { label: 'device', ...deviceSignInNotice(NAME) },
        { label: 'policy', ...policyChangedNotice(NAME, [], { sessionsEnded: 0, codeRunsStopped: 0 }) },
        {
            label: 'policy impact',
            ...policyChangedNotice(NAME, ['Allowed domains: 2 added', 'Passkeys: required'], {
                sessionsEnded: 1,
                codeRunsStopped: 3,
            }),
        },
        { label: 'policy sessions', ...policyChangedNotice(NAME, ['x'], { sessionsEnded: 4, codeRunsStopped: 0 }) },
        { label: 'policy locked', ...policyLockedNotice(NAME) },
        { label: 'repair', ...repairGaveUpNotice(NAME, 3, 'the bundle failed to start') },
        { label: 'repair once, no error', ...repairGaveUpNotice(NAME, 1, null) },
        { label: 'available', ...availableNotice('v1.4.0', '1.3.0') },
        {
            label: 'security',
            ...staleNotice({ reason: 'security', newest: 'v1.0.1', staleDays: 90, security: ['v1.0.1'] }, '1.0.0'),
        },
        {
            label: 'securities',
            ...staleNotice(
                { reason: 'security', newest: 'v1.0.2', staleDays: 90, security: ['v1.0.2', 'v1.0.1'] },
                '1.0.0',
            ),
        },
        {
            label: 'behind',
            ...staleNotice({ reason: 'age', newest: 'v1.2.0', behindDays: 120, staleDays: 90, security: [] }, '1.0.0'),
        },
        {
            label: 'behind a day',
            ...staleNotice({ reason: 'age', newest: 'v1.2.0', behindDays: 1, staleDays: 1, security: [] }, '1.0.0'),
        },
        { label: 'secret flag', ...secretFlagNotice('Ada read its secrets 40 times in the last hour.', 1) },
        { label: 'secret flags', ...secretFlagNotice('Ada read its secrets 40 times in the last hour.', 3) },
        ...[1, 3].map((failures) => ({
            label: `computer start failures ${failures}`,
            ...startFailureNotice('dot-1', NAME, {
                failures,
                firstFailedAt: Date.UTC(2026, 10, 7, 6, 0),
                cause: 'The computer service isn’t available right now.',
                claim: 1,
            }),
        })),
        { label: 'cloud', ...cloudRevokedNotice() },
        { label: 'drill', ...drillFailedNotice('The copy has no snapshot.') },
        { label: 'drill, no error', ...drillFailedNotice(undefined) },
        ...copyNotices.map((notice, i) => ({ label: `copy ${i}`, ...notice! })),
        { label: 'checkpoint', ...checkpointNotice({ busy: 0, log: 10, checkpointed: 10 }, true) },
        { label: 'checkpoint incomplete', ...checkpointNotice({ busy: 1, log: 2400, checkpointed: 1200 }, false) },
        ...gaps.map((notice) => ({ label: 'gap', ...notice })),
        ...reminder.map((notice) => ({ label: 'gap reminder', ...notice })),
        ...snapshots.map((notice) => ({ label: `snapshot ${notice.id} ${notice.kind}`, ...notice })),
        ...jobNotices().map((notice) => ({
            label: `plugin job ${notice.kind}${notice.reminder ? ' reminder' : ''}`,
            ...notice,
        })),
        ...(['in_progress', 'wont_fix', 'done'] as const).map((status) => {
            const notice = matchedNotice(status, ['CB-12', 'CB-14']);
            return { label: `issues ${status}`, ...notice, words: JSON.parse(notice.words) as AppNoticeWords };
        }),
        // socio-173: rollbacks, an update that isn't running, the 7-day guard.
        { label: 'rolled back', ...rolledBackNotice('wiki', NAME, '1.1.0', '1.0.0', NAME) },
        { label: 'rolled back automatically', ...rolledBackNotice('wiki', NAME, '1.1.0', '1.0.0') },
        ...(
            [
                'site_file',
                'prior_not_running',
                'prior_unknown',
                'unlabeled',
                'changed',
                'needs_admin',
                'unavailable',
            ] as const
        ).map((reason) => ({ label: `not running ${reason}`, ...notRunningNotice('wiki', NAME, '1.1.0', reason) })),
        { label: 'not running refused', ...notRunningNotice('wiki', NAME, '1.1.0', 'refused', NAME) },
        { label: 'auto-update stopped', ...autoUpdateStoppedNotice('wiki', NAME) },
        (() => {
            const notice = mentionNotice(NAME, 12, NAME);
            return { label: 'issue mention', ...notice, words: JSON.parse(notice.words) as AppNoticeWords };
        })(),
    ];
    return list.map(({ label, title, message, words }) => ({ label, title, message, words: words! }));
}

describe('every notice from the app', () => {
    const notices = everyNotice();

    it('covers each case its builders write', () => {
        expect(notices.length).toBe(57);
        expect(notices.every((notice) => notice.words)).toBe(true);
    });

    it('writes, in en-US, exactly the English it carries for older clients and logs', () => {
        for (const { label, title, message, words } of notices) {
            expect(
                { title: writeWords(words.title, english), message: writeWords(words.message, english) },
                label,
            ).toEqual({ title, message });
        }
    });

    it('writes only pseudo-locale text in en-XA, with the data (names, keys, errors) as it is', () => {
        for (const { label, words } of notices) {
            const title = writeWords(words.title, pseudo);
            const message = writeWords(words.message, pseudo);
            expect(title, label).toMatch(PSEUDO);
            expect(message, label).toMatch(PSEUDO);
        }
        const device = deviceSignInNotice(NAME).words!;
        expect(writeWords(device.message, pseudo)).toContain(NAME);
        const matched = JSON.parse(matchedNotice('in_progress', ['CB-12']).words) as AppNoticeWords;
        expect(writeWords(matched.message, pseudo)).toContain('CB-12');
    });

    it('has en-US and en-XA words for every app notice key', () => {
        const keys = [...new Set([...flatten(ENGLISH.app).keys()].map((key) => pluralForm(key)?.base ?? key))];
        expect(keys.length).toBeGreaterThan(60);
        for (const key of keys) {
            const full = `notifications:app.${key}` as ServerKey;
            const values = { count: 2, releases: ['v1'], issues: ['CB-1'], volumes: ['v'], size: 1, done: 1, total: 2 };
            expect(english(full, values), key).not.toBe('');
            expect(pseudo(full, values), key).toMatch(PSEUDO);
        }
    });
});

// ── Delivery ─────────────────────────────────────────────────────────────

/** Latin American Spanish with only the device notice's title: the rest falls back to en-US. */
const SPANISH = {
    app: {
        device: { title: 'Nuevo dispositivo conectado' },
        // A fixture title for a plugin job notice (socio-157); its message falls back to en-US.
        // Its item key in another order, to check each language orders a failing job (id and code) its own way.
        plugins: {
            job: { item: '{{code}}: {{job}}', failing: { title: 'Tarea del complemento con fallas: {{plugin}}' } },
        },
        // socio-173: the title of an update that isn't running; its message and reason fall back to en-US.
        plugin: { notRunning: { title: '{{plugin}} {{version}} no está funcionando' } },
    },
};

/** A catalog over en-US and that es-419, built in memory as the server builds its own, every locale offered. */
function fixtureCatalog() {
    const dir = mkdtempSync(join(tmpdir(), 'socio-app-notices-i18n-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const write = (locale: string, ns: string, body: unknown) => {
        mkdirSync(join(dir, locale), { recursive: true });
        writeFileSync(join(dir, locale, `${ns}.json`), JSON.stringify(body));
    };
    write('en-US', 'notifications', ENGLISH);
    write('en-US', 'common', COMMON);
    write('es-419', 'notifications', SPANISH);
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

/** Notifications over a workspace, writing with `makeText`, with a fake channel that records what it sends. */
function setup(makeText: (preference: (userId: string) => string | null | undefined) => ServerTextShape) {
    const db = testDatabase();
    const workspace = new WorkspaceStore(db);
    cleanup.push(() => workspace.close());
    for (const user of USERS) {
        workspace.recordUser(user);
    }
    const notifications = makeNotificationService({
        db,
        secret: { legacy: SECRET },
        web: {
            read: async () => {
                throw new Error('No reads here.');
            },
        },
        log: () => {},
        text: makeText((userId) => workspace.preferences(userId).locale),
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
    const only = (channels: Record<string, boolean>, ...users: string[]) => {
        for (const user of users.length ? users : USERS.map((u) => u.id)) {
            workspace.setPreferences(user, {
                notifications: Object.fromEntries(
                    ['push', 'telegram', 'fake'].map((id) => [id, { enabled: !!channels[id], content: 'message' }]),
                ),
            });
        }
    };
    only({ fake: true });
    /** Bob is using the app elsewhere: notices show in it. */
    const inApp = (userId: string) => notifications.presence.tab(userId, `tab-${userId}-0000`, '/spaces', Date.now());
    const shown = async (userId: string) =>
        (await notifications.inApp(userId)).map(({ title, body }) => ({ title, body }));
    return { db, workspace, notifications, sent, only, inApp, shown };
}

const device = (userId: string) => ({ userId, ...deviceSignInNotice(NAME) });
const DEVICE_EN = {
    title: 'New device signed in',
    body: `The Socio app on ${NAME} signed in to your account. If this wasn't you, sign that device out in Settings.`,
};

describe('a notice from the app, delivered', () => {
    it('tells two admins each in their own language, falling back to en-US where es-419 lacks a key', async () => {
        const f = setup((preference) => createServerText({ catalog: fixtureCatalog(), preference }));
        f.workspace.setPreferences('alice', { locale: 'en-US' });
        f.workspace.setPreferences('bob', { locale: 'es-419' });
        await f.notifications.notifyFromApp(device('alice'));
        await f.notifications.notifyFromApp(device('bob'));
        expect(f.sent.map(({ userId, title, body }) => ({ userId, title, body }))).toEqual([
            { userId: 'alice', title: `Socio: ${DEVICE_EN.title}`, body: DEVICE_EN.body },
            // es-419 has the title only: the message is en-US's, never a key.
            { userId: 'bob', title: 'Socio: Nuevo dispositivo conectado', body: DEVICE_EN.body },
        ]);
        expect(JSON.stringify(f.sent)).not.toMatch(/notifications:|app\.device/);
        // The record keeps what each was sent.
        const rows = f.db.prepare('SELECT userId, title FROM notifications ORDER BY userId').all();
        expect(rows.map((row) => ({ ...row }))).toEqual([
            { userId: 'alice', title: DEVICE_EN.title },
            { userId: 'bob', title: 'Nuevo dispositivo conectado' },
        ]);
    });

    it('writes plain text on push, Telegram and in the app: a name arrives byte for byte', async () => {
        const f = setup((preference) => serverText(preference));
        f.only({ push: true, telegram: true }, 'alice');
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
        await f.notifications.notifyFromApp(device('alice'));
        const payload = decrypt(push.bodies[0]!, browser.ecdh, browser.auth);
        expect(payload.title).toBe(`Socio: ${DEVICE_EN.title}`);
        expect(payload.body).toBe(DEVICE_EN.body);
        expect(telegram).toEqual([
            { to: 'tg-alice', text: `Socio: ${DEVICE_EN.title}\n${DEVICE_EN.body}\n\n${ORIGIN}/settings` },
        ]);
        f.inApp('bob');
        await f.notifications.notifyFromApp(device('bob'));
        expect(await f.shown('bob')).toEqual([DEVICE_EN]);
    });

    it('tells two admins of a failing plugin job each in their own language, en-US where es-419 lacks a key', async () => {
        const f = setup((preference) => createServerText({ catalog: fixtureCatalog(), preference }));
        f.workspace.setPreferences('alice', { locale: 'en-US' });
        f.workspace.setPreferences('bob', { locale: 'es-419' });
        const notice = pluginJobNotice(JOB_PLUGIN, 'failing', false, [job('notion-sync')]);
        for (const userId of ['alice', 'bob']) {
            await f.notifications.notifyFromApp({ userId, trigger: 'plugin_job', ...notice });
        }
        const message = (item: string) =>
            `${NAME}’s job ${item} keeps failing. Open the plugin’s page for the reason. The plugin keeps running.`;
        expect(f.sent.map(({ userId, title, body }) => ({ userId, title, body }))).toEqual([
            {
                userId: 'alice',
                title: `Socio: Plugin job failing: ${NAME}`,
                body: message('notion-sync (unauthorized)'),
            },
            // The message falls back to en-US; the item is es-419's own, in its order.
            {
                userId: 'bob',
                title: `Socio: Tarea del complemento con fallas: ${NAME}`,
                body: message('unauthorized: notion-sync'),
            },
        ]);
        expect(JSON.stringify(f.sent)).not.toMatch(/notifications:|app\.plugins/);
    });

    it('writes a plugin job notice as plain text on push, Telegram and in the app: the name byte for byte', async () => {
        const f = setup((preference) => serverText(preference));
        f.only({ push: true, telegram: true }, 'alice');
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
        // Two failing jobs: a list of words, kept with a stored in-app notice and written when shown.
        const notice = pluginJobNotice(JOB_PLUGIN, 'failing', false, [
            job('notion-sync'),
            job('highlevel-sync', { code: 'timeout' }),
        ]);
        const title = `Plugin job failing: ${NAME}`;
        const body = `2 jobs of ${NAME} keep failing: notion-sync (unauthorized), highlevel-sync (timeout). Open the plugin’s page for the reason. The plugin keeps running.`;
        await f.notifications.notifyFromApp({ userId: 'alice', trigger: 'plugin_job', ...notice });
        const payload = decrypt(push.bodies[0]!, browser.ecdh, browser.auth);
        expect({ title: payload.title, body: payload.body }).toEqual({ title: `Socio: ${title}`, body });
        expect(telegram).toEqual([
            { to: 'tg-alice', text: `Socio: ${title}\n${body}\n\n${ORIGIN}/settings/plugins/lab-events` },
        ]);
        f.inApp('bob');
        await f.notifications.notifyFromApp({ userId: 'bob', trigger: 'plugin_job', ...notice });
        expect(await f.shown('bob')).toEqual([{ title, body }]);
    });

    it('tells two admins that an update isn’t running each in their own language, en-US where es-419 lacks a key', async () => {
        const f = setup((preference) => createServerText({ catalog: fixtureCatalog(), preference }));
        f.workspace.setPreferences('alice', { locale: 'en-US' });
        f.workspace.setPreferences('bob', { locale: 'es-419' });
        const notice = notRunningNotice('wiki', NAME, '1.1.0', 'refused', NAME);
        for (const userId of ['alice', 'bob']) {
            await f.notifications.notifyFromApp({ userId, ...notice });
        }
        const body = `${NAME} 1.1.0 was installed automatically but isn’t running, and it wasn’t rolled back on its own: going back failed: ${NAME}. An admin can check it on its page.`;
        expect(f.sent.map(({ userId, title, body }) => ({ userId, title, body }))).toEqual([
            { userId: 'alice', title: `Socio: ${NAME} 1.1.0 isn’t running`, body },
            { userId: 'bob', title: `Socio: ${NAME} 1.1.0 no está funcionando`, body },
        ]);
        expect(JSON.stringify(f.sent)).not.toMatch(/notifications:|app\.plugin/);
    });

    it('writes rollback notices as plain text on push, Telegram and in the app: the name byte for byte', async () => {
        const f = setup((preference) => serverText(preference));
        f.only({ push: true, telegram: true }, 'alice');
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
        const notice = rolledBackNotice('wiki', NAME, '1.1.0', '1.0.0');
        const title = `${NAME} rolled back to 1.0.0`;
        const body = `${NAME} 1.1.0 wasn’t running after it was installed automatically, so it was rolled back to 1.0.0. 1.1.0 won’t be installed on its own again; an admin can press Update on its page.`;
        await f.notifications.notifyFromApp({ userId: 'alice', ...notice });
        const payload = decrypt(push.bodies[0]!, browser.ecdh, browser.auth);
        expect({ title: payload.title, body: payload.body }).toEqual({ title: `Socio: ${title}`, body });
        expect(telegram).toEqual([
            { to: 'tg-alice', text: `Socio: ${title}\n${body}\n\n${ORIGIN}/settings/plugins/wiki` },
        ]);
        f.inApp('bob');
        const stopped = autoUpdateStoppedNotice('wiki', NAME);
        await f.notifications.notifyFromApp({ userId: 'bob', ...stopped });
        expect(await f.shown('bob')).toEqual([
            {
                title: `${NAME}: Install updates automatically is off`,
                body: `${NAME} was rolled back automatically twice within 7 days, so Install updates automatically was turned off. An admin can turn it on again on its page.`,
            },
        ]);
    });

    it('writes a stored in-app notice in its reader’s language when shown, also after they change it', async () => {
        const f = setup((preference) => serverText(preference));
        f.inApp('bob');
        await f.notifications.notifyFromApp(device('bob'));
        expect(await f.shown('bob')).toEqual([DEVICE_EN]);
        f.workspace.setPreferences('bob', { locale: 'en-XA' });
        const [notice] = await f.shown('bob');
        expect(notice!.title).toMatch(PSEUDO);
        expect(notice!.body).toMatch(PSEUDO);
        expect(notice!.body).toContain(NAME);
        // The row keeps the words by key, and the English for an older build.
        const row = f.db.prepare('SELECT title, body, words FROM notification_in_app').get() as Record<string, string>;
        expect({ title: row.title, body: row.body }).toEqual(DEVICE_EN);
        expect(JSON.parse(row.words)).toEqual(deviceSignInNotice(NAME).words);
    });

    it('still shows notices kept without words, or with words this build can’t read, as they were kept', async () => {
        const f = setup((preference) => serverText(preference));
        f.workspace.setPreferences('bob', { locale: 'en-XA' });
        f.inApp('bob');
        // One a feature sends without words, as before this change.
        await f.notifications.notifyFromApp({
            userId: 'bob',
            trigger: 'test',
            title: 'Old title',
            message: 'Old message',
            path: '/',
        });
        expect(await f.shown('bob')).toEqual([{ title: 'Old title', body: 'Old message' }]);
        // Words an older or newer build wrote that this one can't use: the kept text.
        f.db.prepare("UPDATE notification_in_app SET words = '{not json'").run();
        expect(await f.shown('bob')).toEqual([{ title: 'Old title', body: 'Old message' }]);
        f.db
            .prepare(
                `UPDATE notification_in_app SET words = '{"title":{"key":"notifications:app.gone"},"message":{"key":"notifications:app.gone"}}'`,
            )
            .run();
        expect(await f.shown('bob')).toEqual([{ title: 'Old title', body: 'Old message' }]);
        f.db.prepare(`UPDATE notification_in_app SET words = '{"title":{"key":1},"message":{}}'`).run();
        expect(await f.shown('bob')).toEqual([{ title: 'Old title', body: 'Old message' }]);
        // A row from before the column (null): as kept.
        f.db.prepare('UPDATE notification_in_app SET words = NULL').run();
        expect(await f.shown('bob')).toEqual([{ title: 'Old title', body: 'Old message' }]);
    });

    it('sends a queued notice (issue subscriptions) in the recipient’s language when it goes', async () => {
        const f = setup((preference) => serverText(preference));
        f.workspace.setPreferences('alice', { locale: 'en-XA' });
        const notice = matchedNotice('in_progress', ['CB-12', 'CB-14']);
        await f.notifications.queueFromApp({
            id: 'outbox-1',
            userId: 'alice',
            trigger: 'issue_subscription',
            title: notice.title,
            message: notice.message,
            words: JSON.parse(notice.words) as AppNoticeWords,
            path: '/issues',
        });
        await f.notifications.waitForAppDeliveries(5_000);
        expect(f.sent).toHaveLength(1);
        expect(f.sent[0]!.title).toMatch(/^\[.*\]: \[.*\]$/);
        expect(f.sent[0]!.body).toMatch(PSEUDO);
        expect(f.sent[0]!.body).toContain('CB-12');
        // Its in-app fallback, in en-US once Alice goes back to it.
        f.workspace.setPreferences('alice', { locale: null });
        expect(await f.shown('alice')).toEqual([
            { title: 'Watched issues matched', body: 'All watched issues reached in progress: CB-12, CB-14.' },
        ]);
    });

    // CB-542: a comment's @mention, as the issues' outbox queues it.
    const mention = (userId: string, id: string) => {
        const notice = mentionNotice(NAME, 12, NAME);
        return {
            id,
            userId,
            trigger: 'issue_mention',
            title: notice.title,
            message: notice.message,
            words: JSON.parse(notice.words) as AppNoticeWords,
            path: '/issues/CB-12',
        };
    };
    const MENTION_EN = { title: `${NAME} mentioned you`, body: `On CB-12: ${NAME}` };

    it('sends a comment mention to two people each in their own language, en-US where es-419 lacks its keys', async () => {
        const f = setup((preference) => createServerText({ catalog: fixtureCatalog(), preference }));
        f.workspace.setPreferences('alice', { locale: 'en-XA' });
        f.workspace.setPreferences('bob', { locale: 'es-419' });
        await f.notifications.queueFromApp(mention('alice', 'mention-1'));
        await f.notifications.queueFromApp(mention('bob', 'mention-2'));
        await f.notifications.waitForAppDeliveries(5_000);
        const byUser = Object.fromEntries(f.sent.map(({ userId, title, body }) => [userId, { title, body }]));
        expect(byUser.alice!.title).toMatch(/^\[.*\]: \[.*\]$/);
        expect(byUser.alice!.body).toMatch(PSEUDO);
        expect(byUser.alice!.body).toContain(NAME);
        // es-419 has no words for it: en-US's, never a key.
        expect(byUser.bob).toEqual({ title: `Socio: ${MENTION_EN.title}`, body: MENTION_EN.body });
        expect(JSON.stringify(f.sent)).not.toMatch(/notifications:|app\.issues/);
    });

    it('writes a comment mention as plain text on push, Telegram and in the app: a name arrives byte for byte', async () => {
        const f = setup((preference) => serverText(preference));
        f.only({ push: true, telegram: true }, 'alice');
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
        await f.notifications.queueFromApp(mention('alice', 'mention-3'));
        await f.notifications.waitForAppDeliveries(5_000);
        const payload = decrypt(push.bodies[0]!, browser.ecdh, browser.auth);
        expect(payload.title).toBe(`Socio: ${MENTION_EN.title}`);
        expect(payload.body).toBe(MENTION_EN.body);
        expect(telegram).toEqual([
            { to: 'tg-alice', text: `Socio: ${MENTION_EN.title}\n${MENTION_EN.body}\n\n${ORIGIN}/issues/CB-12` },
        ]);
        expect(await f.shown('alice')).toEqual([MENTION_EN]);
    });

    it('sends a queued notice an older build kept without words in its English', async () => {
        const f = setup((preference) => serverText(preference));
        f.workspace.setPreferences('alice', { locale: 'en-XA' });
        await f.notifications.queueFromApp({
            id: 'outbox-2',
            userId: 'alice',
            trigger: 'issue_subscription',
            title: 'Watched issues matched',
            message: 'All watched issues reached done: CB-1.',
            path: '/issues',
        });
        await f.notifications.waitForAppDeliveries(5_000);
        expect(f.sent.map(({ body }) => body)).toEqual(['All watched issues reached done: CB-1.']);
    });
});

describe('the channels’ notes', () => {
    it('come with their codes beside the English, and Telegram names an account without a username by code', async () => {
        const f = setup((preference) => serverText(preference));
        let link: TelegramLink | undefined;
        let status = 'online';
        f.notifications.register(
            telegramNotificationChannel({
                get telegram() {
                    return { status, sendDirect: async () => 1, sendPhotoDirect: async () => undefined };
                },
                workspace: { telegram: { linkFor: async () => link } },
            } as never),
        );
        const views = async () =>
            Object.fromEntries(
                (await f.notifications.views('alice')).map((view) => [
                    view.id,
                    { note: view.note, noteCode: view.noteCode, targets: view.targets },
                ]),
            );
        expect(await views()).toMatchObject({
            push: {
                note: 'Turn it on in each browser or installed app you want them in.',
                noteCode: 'push.no_devices',
                targets: [],
            },
            telegram: {
                note: 'Link your Telegram account first (Settings → Telegram).',
                noteCode: 'telegram.not_linked',
            },
            // A channel without a code keeps its note as it is (none here).
            fake: { note: undefined, noteCode: undefined },
        });
        link = { telegramUserId: 'tg-1', linkedAt: 1 } as TelegramLink;
        status = 'offline';
        expect((await views()).telegram).toMatchObject({
            note: 'Telegram is not connected right now.',
            noteCode: 'telegram.offline',
        });
        status = 'online';
        expect((await views()).telegram!.targets).toEqual([
            { id: 'tg-1', label: 'Telegram', labelCode: 'telegram.unnamed', createdAt: 1 },
        ]);
        link = { telegramUserId: 'tg-1', linkedAt: 1, username: 'ada' } as TelegramLink;
        expect((await views()).telegram!.targets).toEqual([{ id: 'tg-1', label: '@ada', createdAt: 1 }]);
    });
});

/** `writeWords` itself: nesting, and what it refuses. */
describe('notice words', () => {
    const t: ServerT = english;
    it('writes nested words in the same language and gives nothing for a key it lacks', () => {
        expect(
            writeWords(
                {
                    key: 'notifications:app.issues.matched.message',
                    values: { status: { key: 'notifications:app.issues.status.done' }, issues: ['CB-1'] },
                },
                t,
            ),
        ).toBe('All watched issues reached done: CB-1.');
        expect(writeWords({ key: 'notifications:app.gone' }, t)).toBe('');
        expect(
            writeWords(
                { key: 'notifications:app.then', values: { first: { key: 'notifications:app.gone' }, next: 'x' } },
                t,
            ),
        ).toBe('');
    });
});
