// A schedule's and a goal's approval request in its person's language
// (`@socio/shared/approval-words`): the words' shape, a missing
// translation, plain text on every path (the push, the Telegram notice),
// two readers of one request, and en-US giving back the English it always
// was. tests/schedules.test.ts and tests/goals.test.ts hold the stored
// English to the words for real requests.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    approvalSummary,
    approvalText,
    checkApprovalWords,
    parseApprovalWords,
    type ApprovalWords,
} from '@socio/shared/approval-words';
import type { ApprovalView } from '@socio/shared/approvals';

import type { ApprovalsConfigShape, PendingListener } from '../src/server/approvals/contract.js';
import { approvalNotice, approvalNotices } from '../src/server/approvals/notices.js';
import { loadI18nCatalog } from '../src/server/i18n/catalog.js';
import type { ServerT } from '../src/server/i18n/contract.js';
import { createServerText } from '../src/server/i18n/server-text.js';
import { approvalPush } from '../src/server/notifications/approval-pushes.js';
import { goalSetWords, scheduleCreateWords } from '../src/server/schedules/approval-words.js';

/** Every character a channel might parse as markup: HTML's, and Telegram's Markdown's. */
const NAME = 'A<b & *c_d*';
const ORIGIN = 'https://brain.example';
/** 2026-12-22 08:00 UTC: 09:00 in Paris. */
const FIRST_RUN = Date.UTC(2026, 11, 22, 8, 0);
/** That first run as es-419 writes it, in Paris (Intl's own form, which varies with ICU). */
const SPANISH_FIRST_RUN = new Intl.DateTimeFormat('es-419', {
    timeZone: 'Europe/Paris',
    dateStyle: 'medium',
    timeStyle: 'short',
}).format(FIRST_RUN);

const cleanup: (() => unknown)[] = [];
afterEach(() => {
    for (const step of cleanup.splice(0).reverse()) {
        step();
    }
    vi.restoreAllMocks();
});

const source = (ns: string) => JSON.parse(readFileSync(`packages/i18n/locales/en-US/${ns}.json`, 'utf8'));

/**
 * Latin American Spanish with a schedule's summary, cadence and turn lines and a daily phrase only
 * (the rest falls back to en-US key by key), and the Telegram notice
 * without its card line and buttons.
 */
const SPANISH = {
    'approvals.requests': {
        schedule: {
            summary: 'Programar «{{title}}», {{cadence}}',
            cadence: 'Frecuencia: {{cadence}} ({{zone}}); primera vez el {{firstRun}} ({{zone}}).',
            turn: 'Ejecuta un turno de este socio en tu nombre:\n{{prompt}}',
        },
        goal: { summary: 'Trabajar en «{{title}}», {{cadence}}' },
    },
    // Only a daily phrase at a time: a weekly one falls back to en-US's words.
    'schedules.cadence': {
        notation: {
            'days-at_one': 'cada día a las {{time}}',
            'days-at_many': 'cada {{count}} días a las {{time}}',
            'days-at_other': 'cada {{count}} días a las {{time}}',
        },
    },
    'telegram.bot': {
        approval: {
            notice: {
                needed: 'Aprobación pendiente: {{summary}}.',
                decide: 'Apruébalo o recházalo abajo, o en $t(common:product): {{where}}',
                carries_on: { dm: 'El socio sigue aquí cuando decidas.' },
                approve: 'Aprobar',
            },
        },
    },
};

/** A catalog over the en-US sources and SPANISH, with every locale offered. */
function catalog() {
    const dir = mkdtempSync(join(tmpdir(), 'socio-approval-words-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const write = (locale: string, ns: string, body: unknown) => {
        mkdirSync(join(dir, locale), { recursive: true });
        writeFileSync(join(dir, locale, `${ns}.json`), JSON.stringify(body));
    };
    for (const ns of ['approvals.requests', 'schedules.cadence', 'telegram.bot', 'common', 'notifications']) {
        write('en-US', ns, source(ns));
    }
    for (const [ns, body] of Object.entries(SPANISH)) {
        write('es-419', ns, body);
    }
    const loaded = loadI18nCatalog({
        buildDir: join(dir, 'no-build'),
        sourceDir: dir,
        preferSources: true,
        release: 't',
    });
    const manifest = loaded.manifest();
    return {
        manifest: () => ({
            ...manifest,
            locales: Object.fromEntries(
                Object.entries(manifest.locales).map(([tag, entry]) => [
                    tag,
                    { ...entry, coverage: 1, missingEssential: 0 },
                ]),
            ),
        }),
        file: loaded.file,
    };
}

const LOCALES: Record<string, string> = { ana: 'es-419', alice: 'en-US' };
function text() {
    return createServerText({ catalog: catalog(), preference: (userId) => LOCALES[userId] ?? null });
}
const reader = (userId: string) => {
    const words = text();
    return { t: words.tFor(userId, 'plain'), locale: words.localeFor(userId) };
};

/** A request as the server stores it: the English the words give in en-US, and the words. */
function request(words: ApprovalWords, extra: Partial<ApprovalView> = {}): ApprovalView {
    // Room enough for the words' own lines, which are never empty; the blanks after them are dropped.
    const blanks = Array.from({ length: 8 }, () => '');
    const english = approvalText({ summary: '', details: blanks, words }, reader('alice').t, 'en-US');
    return {
        id: 'ap1',
        dotId: 'dot-1',
        dotName: 'Ada',
        capability: words.code,
        capabilityLabel: 'Create a schedule',
        summary: english.summary,
        details: english.details.filter(Boolean),
        words,
        status: 'pending',
        createdAt: FIRST_RUN - 60_000,
        expiresAt: FIRST_RUN + 86_400_000,
        ...extra,
    };
}

const turnWords = scheduleCreateWords(
    {
        title: NAME,
        cadence: 'every day at 09:00',
        timezone: 'Europe/Paris',
        action: { kind: 'turn', prompt: `Check ${NAME} and {{this}}.` },
    },
    FIRST_RUN,
    undefined,
)!;
const jobWords = scheduleCreateWords(
    { title: 'Prices', cadence: '0 9 * * 1-5', timezone: 'UTC', action: { kind: 'job', jobId: 'j1' } },
    FIRST_RUN,
    { name: NAME, version: 3, timeoutSeconds: 3600 },
)!;
const goalWords = goalSetWords({ title: NAME, cadence: 'every week on monday at 08:30', detail: 'Read the notes.' });

describe('the words of a request', () => {
    it('keep only shapes this build knows', () => {
        expect(checkApprovalWords(turnWords)).toBe(turnWords);
        expect(checkApprovalWords(goalWords)).toBe(goalWords);
        expect(checkApprovalWords(jobWords)).toBe(jobWords);
        expect(turnWords.values.cadencePhrase).toEqual({ kind: 'days', every: 1, at: { hour: 9, minute: 0 } });
        expect(jobWords.values.cadencePhrase).toBeNull();
        // A job that can't be named has no words: its text is shown.
        expect(
            scheduleCreateWords(
                { title: 'x', cadence: 'every day', timezone: 'UTC', action: { kind: 'job', jobId: 'gone' } },
                FIRST_RUN,
                undefined,
            ),
        ).toBeUndefined();
        for (const bad of [
            null,
            'words',
            [],
            { code: 'schedule.create' },
            { code: 'unknown.code', values: {} },
            { ...goalWords, extra: 1 },
            { ...goalWords, values: { ...goalWords.values, title: 3 } },
            { ...goalWords, values: { ...goalWords.values, cadencePhrase: { kind: 'cron', every: 1 } } },
            {
                ...goalWords,
                values: { ...goalWords.values, cadencePhrase: { kind: 'days', every: 1, at: { hour: 25, minute: 0 } } },
            },
            { ...turnWords, values: { ...turnWords.values, firstRun: 'soon' } },
            { ...turnWords, values: { ...turnWords.values, action: { kind: 'job', name: 'x' } } },
        ]) {
            expect(checkApprovalWords(bad), JSON.stringify(bad)).toBeUndefined();
        }
        expect(parseApprovalWords(JSON.stringify(goalWords))).toEqual(goalWords);
        expect(parseApprovalWords('{not json')).toBeUndefined();
        expect(parseApprovalWords(null)).toBeUndefined();
    });

    it('give back the stored English in en-US, byte for byte, and plain text unescaped', () => {
        const { t } = reader('alice');
        expect(approvalText(request(turnWords), t, 'en-US')).toEqual({
            summary: `Schedule “${NAME}”, every day at 09:00`,
            details: [
                'Cadence: every day at 09:00 (Europe/Paris); first run 22 Dec 2026, 09:00 (Europe/Paris).',
                `Runs a turn of this socio as you, on your inference, in its own conversation:\nCheck ${NAME} and {{this}}.`,
                'Pause or cancel it any time under Schedules & jobs.',
            ],
        });
        expect(approvalText(request(jobWords), t, 'en-US').details[1]).toBe(
            `Runs the job “${NAME}” (version 3, at most 3600 s) in this socio’s computer.`,
        );
        expect(approvalText(request(goalWords), t, 'en-US')).toEqual({
            summary: `Work toward “${NAME}”, every week on monday at 08:30`,
            details: ['Read the notes.', 'It runs in a conversation of its own, as you, until it is done.'],
        });
    });

    it('fall back to en-US key by key in a locale that lacks some, never a raw key', () => {
        const { t, locale } = reader('ana');
        expect(locale).toBe('es-419');
        expect(approvalText(request(turnWords), t, locale)).toEqual({
            summary: `Programar «${NAME}», cada día a las 09:00`,
            details: [
                `Frecuencia: cada día a las 09:00 (Europe/Paris); primera vez el ${SPANISH_FIRST_RUN} (Europe/Paris).`,
                `Ejecuta un turno de este socio en tu nombre:\nCheck ${NAME} and {{this}}.`,
                // Missing in es-419: en-US's.
                'Pause or cancel it any time under Schedules & jobs.',
            ],
        });
        expect(approvalText(request(goalWords), t, locale).summary).toBe(
            `Trabajar en «${NAME}», every week on monday at 08:30`,
        );
        expect(approvalText(request(goalWords), t, locale).details).toEqual([
            'Read the notes.',
            'It runs in a conversation of its own, as you, until it is done.',
        ]);
    });

    it('show the stored text when there are none, they can’t be read or a word is missing everywhere', () => {
        const { t } = reader('ana');
        const old = { summary: 'Schedule “Old”, every day', details: ['Old line.'] };
        expect(approvalText(old, t, 'es-419')).toEqual(old);
        expect(approvalText({ ...old, words: null }, t, 'es-419')).toEqual(old);
        // A view a client was given partly (a list's item, no details): its summary, no lines.
        expect(approvalText({ summary: old.summary }, t, 'es-419')).toEqual({ summary: old.summary, details: [] });
        expect(approvalText({ ...old, words: { code: 'newer.code', values: {} } as never }, t, 'es-419')).toEqual(old);
        const empty: typeof t = () => '';
        expect(approvalText({ ...old, words: goalWords }, empty, 'es-419')).toEqual(old);
        expect(approvalSummary({ summary: old.summary, words: goalWords }, empty)).toBe(old.summary);
        // One word missing anywhere, a cadence's clock or weekday included: the stored text, whole.
        const weekly = request(
            goalSetWords({ title: NAME, cadence: 'every week on monday at 09:00', detail: 'Read the notes.' }),
        );
        for (const lacking of ['schedules.cadence:clock', 'schedules.cadence:notation.day.monday']) {
            const without: typeof t = (key, values) => (key === lacking ? '' : t(key, values));
            expect(approvalText(weekly, without, 'es-419'), lacking).toEqual({
                summary: weekly.summary,
                details: weekly.details,
            });
            expect(approvalSummary(weekly, without), lacking).toBe(weekly.summary);
        }
        // Damaged schedule words Intl couldn't format are never read: the stored text, never a throw.
        for (const values of [{ timezone: 'not-a-zone' }, { firstRun: 1e20 }]) {
            const damaged = { ...turnWords, values: { ...turnWords.values, ...values } };
            expect(checkApprovalWords(damaged), JSON.stringify(values)).toBeUndefined();
            expect(approvalText({ ...old, words: damaged }, t, 'es-419')).toEqual(old);
        }
        // A line the server adds after the words' own (a room's) stays as stored.
        const room = request(goalWords, { details: [...request(goalWords).details, 'Asked in the room “Ops”.'] });
        expect(approvalText(room, t, 'es-419').details.at(-1)).toBe('Asked in the room “Ops”.');
    });
});

describe('the push of a waiting request', () => {
    const sources = {
        workspace: { isDeactivated: () => false, dot: () => undefined },
        textShown: () => true,
    };

    it('says the summary in each reader’s language, as plain text', () => {
        const view = request(turnWords);
        const push = approvalPush(view, { userId: 'ana', threadId: null }, sources);
        const message = push.message as (t: ServerT) => string;
        expect(message(reader('ana').t)).toBe(`Programar «${NAME}», cada día a las 09:00`);
        expect(message(reader('alice').t)).toBe(view.summary);
        // Someone who never chose a language reads en-US: the stored English, exactly.
        expect(message(reader('nobody').t)).toBe(view.summary);
        // An older request, without words, keeps its text as a plain string, as before.
        expect(approvalPush({ ...view, words: null }, { userId: 'ana', threadId: null }, sources).message).toBe(
            view.summary,
        );
    });
});

describe('the Telegram notice of a waiting request', () => {
    it('is the English it always was in en-US, on every variant', () => {
        const en = reader('alice');
        const long = request(goalWords, {
            words: goalSetWords({ title: NAME, cadence: 'every day', detail: 'x'.repeat(2000) }),
        });
        const variants: Array<[ApprovalView, string | undefined]> = [
            [request(turnWords), ORIGIN],
            [request(jobWords), undefined],
            [
                request(goalWords, {
                    auto: { verdict: 'escalated', reason: NAME, cause: 'model', risk: null } as never,
                }),
                `${ORIGIN}/`,
            ],
            [{ ...long, ...approvalText(long, en.t, 'en-US') }, ORIGIN],
            [request(goalWords, { card: { kind: 'app_access' } as never }), ORIGIN],
            [request(goalWords, { card: { kind: 'app_access' } as never }), undefined],
        ];
        for (const [view, origin] of variants) {
            for (const kind of ['dm', 'topic', 'group'] as const) {
                expect(approvalNotice(view, origin, kind, en)).toBe(approvalNotice(view, origin, kind));
            }
        }
        expect(approvalNotice(request(turnWords), ORIGIN, 'dm', en)).toBe(
            [
                `Approval needed: Schedule “${NAME}”, every day at 09:00.`,
                'Cadence: every day at 09:00 (Europe/Paris); first run 22 Dec 2026, 09:00 (Europe/Paris).',
                `Runs a turn of this socio as you, on your inference, in its own conversation:\nCheck ${NAME} and {{this}}.`,
                'Pause or cancel it any time under Schedules & jobs.',
                `Approve or deny it below, or in Socio: ${ORIGIN}/approvals/ap1`,
                'The socio carries on here once you decide.',
            ].join('\n'),
        );
    });

    it('is sent in its person’s language, plain, with their buttons', async () => {
        let listener: PendingListener | undefined;
        const sendDirect = vi.fn(async () => 1);
        approvalNotices({
            approvals: { onPending: (fn) => void (listener = fn) },
            links: {
                threadInfo: async () => ({ kind: 'dm', chatId: '42', topicId: null }),
                linkFor: async () => ({ telegramUserId: '42' }),
            },
            config: { appOrigin: ORIGIN } as ApprovalsConfigShape,
            telegram: () => ({
                status: 'online',
                sendDirect,
                reaches: async () => true,
                sendToConversation: async () => {},
            }),
            text: text(),
        });
        listener!(request(turnWords), { userId: 'ana', threadId: 't1' });
        await vi.waitFor(() => expect(sendDirect).toHaveBeenCalledTimes(1));
        listener!(request(turnWords), { userId: 'alice', threadId: 't1' });
        await vi.waitFor(() => expect(sendDirect).toHaveBeenCalledTimes(2));
        const [spanish, english] = sendDirect.mock.calls as unknown as Array<
            [string, string, undefined, { buttons: { inline_keyboard: Array<Array<{ text: string }>> } }]
        >;
        expect(spanish![1]).toBe(
            [
                `Aprobación pendiente: Programar «${NAME}», cada día a las 09:00.`,
                `Frecuencia: cada día a las 09:00 (Europe/Paris); primera vez el ${SPANISH_FIRST_RUN} (Europe/Paris).`,
                `Ejecuta un turno de este socio en tu nombre:\nCheck ${NAME} and {{this}}.`,
                'Pause or cancel it any time under Schedules & jobs.',
                `Apruébalo o recházalo abajo, o en Socio: ${ORIGIN}/approvals/ap1`,
                'El socio sigue aquí cuando decidas.',
            ].join('\n'),
        );
        // `deny` is missing in es-419: en-US's.
        expect(spanish![3].buttons.inline_keyboard[0]!.map((button) => button.text)).toEqual(['Aprobar', 'Deny']);
        expect(english![1]).toBe(approvalNotice(request(turnWords), ORIGIN, 'dm'));
        expect(english![3].buttons.inline_keyboard[0]!.map((button) => button.text)).toEqual(['Approve', 'Deny']);
    });
});
