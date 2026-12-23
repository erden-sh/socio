// A schedule's cadence in the reader's language (docs/I18N.md "Schedule
// wording"): the server sends structured words (`cadenceWords`) beside its
// English (`cadenceInWords`), and a client renders them with
// `cadenceSentence`. In en-US that is the English, byte for byte, for every
// kind of cadence; other locales get Intl's weekday and month names, their
// own plurals and their own clock, and a missing key falls back to en-US.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createI18n } from '@socio/i18n';
import type { Dictionary } from '@socio/i18n/keys';
import { pseudoDictionary } from '@socio/i18n/pseudo';
import type { GoalView, ScheduleView } from '@socio/shared/schedule-types';
import {
    cadenceNotation,
    cadenceSentence,
    type CadencePhraseWords,
    type CadenceT,
    type CadenceWords,
} from '@socio/shared/schedules/cadence-words';

import { cadenceInWords, cadencePhrase, cadenceWords, parseCadence } from '../src/server/schedules/cadence.js';
import { scheduleDetailView, schedulesView, type ScheduleViewSources } from '../src/server/schedules/detail.js';

const ENGLISH = JSON.parse(readFileSync('packages/i18n/locales/en-US/schedules.cadence.json', 'utf8')) as Dictionary;

/**
 * Latin American Spanish, without `cron.raw`, `phrase.days`, `phrase.hours-at`, `cron.hourly`
 * and `cron.every-days`: they fall back to en-US. Its clock is the locale's own.
 */
const SPANISH = {
    clock: '{{at, datetime(timeStyle: short)}}',
    list: { two: '{{first}} y {{second}}', more: '{{first}}, {{rest}}' },
    phrase: {
        minutes_one: 'Cada {{count}} minuto',
        minutes_many: 'Cada {{count}} minutos',
        minutes_other: 'Cada {{count}} minutos',
        hours_one: 'Cada hora',
        hours_many: 'Cada {{count}} horas',
        hours_other: 'Cada {{count}} horas',
        'hours-past_one': 'Cada hora a los :{{minute}}',
        'hours-past_many': 'Cada {{count}} horas a los :{{minute}}',
        'hours-past_other': 'Cada {{count}} horas a los :{{minute}}',
        'days-at_one': 'Todos los días a las {{time}}',
        'days-at_many': 'Cada {{count}} días a las {{time}}',
        'days-at_other': 'Cada {{count}} días a las {{time}}',
        weeks_one: 'Cada semana',
        weeks_many: 'Cada {{count}} semanas',
        weeks_other: 'Cada {{count}} semanas',
        'weeks-on-at_one': 'Cada semana el {{day}} a las {{time}}',
        'weeks-on-at_many': 'Cada {{count}} semanas el {{day}} a las {{time}}',
        'weeks-on-at_other': 'Cada {{count}} semanas el {{day}} a las {{time}}',
    },
    cron: {
        at: '{{days}} a las {{times}}',
        'at-months': '{{days}} a las {{times}} en {{months}}',
        every: '{{times}}',
        step_one: 'cada minuto',
        step_many: 'cada {{count}} minutos',
        step_other: 'cada {{count}} minutos',
        'every-day': 'todos los días',
        weekdays: 'de lunes a viernes',
        'weekdays-at': 'de lunes a viernes',
        'named-at': 'cada {{days}}',
        'month-days': 'el día {{days}} del mes',
    },
};

/** Brazilian Portuguese, a few keys only; its clock is en-US's format string, in pt-BR. */
const PORTUGUESE = {
    list: { two: '{{first}} e {{second}}', more: '{{first}}, {{rest}}' },
    phrase: {
        weeks_one: 'Toda semana',
        weeks_many: 'A cada {{count}} semanas',
        weeks_other: 'A cada {{count}} semanas',
        'weeks-on_one': 'Toda semana na {{day}}',
        'weeks-on_many': 'A cada {{count}} semanas na {{day}}',
        'weeks-on_other': 'A cada {{count}} semanas na {{day}}',
    },
    cron: {
        at: '{{days}} às {{times}}',
        'at-months': '{{days}} às {{times}} em {{months}}',
        'named-at': 'toda {{days}}',
        'every-day': 'todos os dias',
    },
};

/** The `schedules.cadence` translate function in `locale`, through i18next as the web client sets it up. */
function translator(locale: string, resources: Record<string, Dictionary>) {
    const i18n = createI18n({
        locale,
        namespaces: ['schedules.cadence'],
        resources: {
            'en-US': { 'schedules.cadence': ENGLISH },
            ...Object.fromEntries(Object.entries(resources).map(([tag, dict]) => [tag, { 'schedules.cadence': dict }])),
        },
        // As in the browser: React escapes, so the dictionary's values aren't.
        escapeValue: false,
    });
    return i18n.t.bind(i18n) as unknown as CadenceT;
}

/** `cadenceSentence` in `locale`, through i18next as the web client sets it up. */
function renderer(locale: string, resources: Record<string, Dictionary> = {}) {
    const t = translator(locale, resources);
    return (text: string) => cadenceSentence(cadenceWords(text), t, locale);
}

/** `cadenceNotation` in `locale`: the stored cadence as written, as the Schedules list shows it. */
function notation(locale: string, resources: Record<string, Dictionary> = {}) {
    const t = translator(locale, resources);
    return (stored: string) => {
        const phrase = cadencePhrase(stored);
        return phrase ? cadenceNotation(phrase, t) : stored;
    };
}

/** Every kind and branch `cadenceInWords` has, phrases and crons. */
const CASES = [
    // Phrases: minutes, hours (plain, a clock time, minutes past), days, weeks.
    'every minute',
    'every 1 minute',
    'every 15 minutes',
    'every 1000 minutes',
    'every hour',
    'hourly',
    'every 6 hours',
    'every 2 hours at :30',
    'every hour at :05',
    'every 3 hours at 09:15',
    'every hour at 7pm',
    'every day',
    'daily',
    'daily at 9am',
    'every day at 09:00',
    'every day at 00:00',
    'every 3 days at 7pm',
    'every 2 days',
    'every week',
    'weekly on sunday',
    'every monday',
    'every monday at 8:30',
    'every 2 weeks',
    'every 2 weeks on fri at 17:00',
    'every 3 weeks at 06:45',
    'every week on wednesday',
    'every saturday at 23:59',
    // Crons: aliases.
    '@hourly',
    '@daily',
    '@midnight',
    '@weekly',
    '@monthly',
    // Crons: hourly, steps, set times.
    '0 * * * *',
    '30 * * * *',
    '5 * * * 1-5',
    '*/15 * * * *',
    '*/30 * * * 1-5',
    '*/20 * * * 0,6',
    '*/10 * 1 * *',
    '0,30 * * * *',
    '0 9 * * *',
    '0 9 * * 1-5',
    '0 9 * * mon-fri',
    '0 9 * * mon,thu',
    '0 9 * * 1,3,5',
    '0 9 * * 0',
    '0 9 * * 7',
    '0 8,17 * * *',
    '0 */6 * * *',
    '0,30 9,17 * * *',
    '15 7 * * sat,sun',
    // Crons: days of the month, both day fields, months.
    '0 0 1 * *',
    '0 9 1,15 * *',
    '0 9 1,10,20 * *',
    '0 9 1 * 1-5',
    '0 9 1,15 * mon',
    '0 9 * 1,7 *',
    '0 9 * jan,apr,jul,oct *',
    '0 9 1 1 *',
    '30 * * 12 *',
    '*/15 * * 6-8 *',
    '0 9 1,15 * 1-5',
    '0 9 * 3 1-5',
    '0 9 1 2,8 mon,fri',
    '*/30 * 1 * 1 ',
    // Not spelled out, and not a cadence at all.
    '*/15 9-17 * * 1-5',
    '5,10,15 9,10 * * *',
    'sometimes',
    '',
];

describe('en-US', () => {
    const english = renderer('en-US');
    it('renders every kind exactly as the server’s English', () => {
        for (const text of CASES) {
            expect(english(text), text).toBe(cadenceInWords(text));
        }
    });

    it('says "Every minute" for a cron of every minute, where the English says "Every 1 minutes"', () => {
        // The one deliberate difference: a cron step of one minute. The
        // minimum interval (15 minutes by default) keeps it from being stored.
        expect(cadenceInWords('* * * * *')).toBe('Every 1 minutes');
        expect(english('* * * * *')).toBe('Every minute');
    });

    it('reads times in the schedule’s zone, wherever the reader is', () => {
        const zone = process.env.TZ;
        try {
            process.env.TZ = 'Pacific/Kiritimati';
            expect(english('every day at 23:30')).toBe('Every day at 23:30');
            expect(english('0 0 * * 1-5')).toBe('Every weekday at 00:00');
        } finally {
            process.env.TZ = zone;
        }
    });
});

describe('es-419', () => {
    const spanish = renderer('es-419', { 'es-419': SPANISH });
    it('names weekdays and months through Intl, with its plurals and its own clock', () => {
        expect(spanish('every 2 weeks')).toBe('Cada 2 semanas');
        expect(spanish('every week')).toBe('Cada semana');
        expect(spanish('every 2 weeks on friday at 17:00')).toBe('Cada 2 semanas el viernes a las 5:00 p.m.');
        expect(spanish('every monday at 08:30')).toBe('Cada semana el lunes a las 8:30 a.m.');
        expect(spanish('every day at 09:00')).toBe('Todos los días a las 9:00 a.m.');
        expect(spanish('every 3 days at 00:00')).toBe('Cada 3 días a las 12:00 a.m.');
        expect(spanish('every 6 hours')).toBe('Cada 6 horas');
        expect(spanish('every hour at :05')).toBe('Cada hora a los :05');
        expect(spanish('every 15 minutes')).toBe('Cada 15 minutos');
        expect(spanish('0 9 * * 1-5')).toBe('De lunes a viernes a las 9:00 a.m.');
        expect(spanish('0 9 * * mon,thu')).toBe('Cada lunes y jueves a las 9:00 a.m.');
        expect(spanish('0 9 * * 1,3,5')).toBe('Cada lunes, miércoles y viernes a las 9:00 a.m.');
        expect(spanish('0 8,17 * * *')).toBe('Todos los días a las 8:00 a.m. y 5:00 p.m.');
        expect(spanish('0 9 * 1,7 *')).toBe('Todos los días a las 9:00 a.m. en enero y julio');
        expect(spanish('@monthly')).toBe('El día 1 del mes a las 12:00 a.m.');
    });

    it('falls back to en-US, key by key, for what it lacks', () => {
        // `cron.raw`, `phrase.days` (no time) and `cron.hourly` are missing.
        expect(spanish('*/15 9-17 * * 1-5')).toBe('Cron: */15 9-17 * * 1-5');
        expect(spanish('every 2 days')).toBe('Every 2 days');
        expect(spanish('30 * * * *')).toBe('Every hour at :30');
        for (const text of CASES) {
            expect(spanish(text), text).not.toMatch(/schedules\.cadence|phrase\.|cron\.[a-z]/);
        }
    });

    it('falls back to en-US’s variant, never its own plain form, when a variant is missing', () => {
        // Spanish has `phrase.hours` and `cron.every` but not `phrase.hours-at`
        // or `cron.every-days`: the time and the days stay, through en-US's
        // variant (an i18next context would have fallen to the plain form).
        expect(spanish('every 3 hours at 09:15')).toBe('Every 3 hours at 9:15 a.m.');
        expect(spanish('every 6 hours')).toBe('Cada 6 horas');
        expect(spanish('*/30 * * * 1-5')).toBe('Cada 30 minutos de lunes a viernes');
        expect(spanish('*/15 * * * *')).toBe('Cada 15 minutos');
        // Portuguese has `phrase.weeks` and `phrase.weeks-on` but not `phrase.weeks-on-at`.
        const portuguese = renderer('pt-BR', { 'pt-BR': PORTUGUESE });
        expect(portuguese('every 2 weeks on friday at 17:00')).toBe('Every 2 weeks on sexta-feira at 17:00');
    });

    it('falls back to en-US for a locale with none of it, with Intl’s names and the en-US clock', () => {
        const bare = renderer('es-419');
        expect(bare('every 2 weeks on friday at 17:00')).toBe('Every 2 weeks on viernes at 17:00');
        expect(bare('0 9 * * 1-5')).toBe('Every weekday at 09:00');
    });
});

describe('pt-BR', () => {
    const portuguese = renderer('pt-BR', { 'pt-BR': PORTUGUESE });
    it('names weekdays and months through Intl, with its plurals, on a 24-hour clock', () => {
        expect(portuguese('every 2 weeks')).toBe('A cada 2 semanas');
        expect(portuguese('every week on wednesday')).toBe('Toda semana na quarta-feira');
        expect(portuguese('every 3 weeks on monday')).toBe('A cada 3 semanas na segunda-feira');
        expect(portuguese('0 9 * * mon,thu')).toBe('Toda segunda-feira e quinta-feira às 09:00');
        expect(portuguese('0 17 * 3,9 *')).toBe('Todos os dias às 17:00 em março e setembro');
        expect(portuguese('0 9 * * 1,3,5')).toBe('Toda segunda-feira, quarta-feira e sexta-feira às 09:00');
    });
});

it('renders every case in en-XA, the pseudo-locale, from its dictionary', () => {
    const pseudo = renderer('en-XA', { 'en-XA': pseudoDictionary(ENGLISH) });
    for (const text of CASES.filter((text) => cadenceWords(text).kind !== 'text')) {
        const said = pseudo(text);
        expect(said, text).not.toBe(cadenceInWords(text));
        expect(said, text).not.toMatch(/schedules\.cadence|phrase\.|cron\.[a-z]/);
    }
});

it('builds structured words for each kind', () => {
    const cases: Array<[string, CadenceWords]> = [
        ['every 15 minutes', { kind: 'minutes', every: 15 }],
        ['every 2 hours at :30', { kind: 'hours', every: 2, pastHour: 30 }],
        ['every 3 hours at 09:15', { kind: 'hours', every: 3, at: { hour: 9, minute: 15 } }],
        ['every 3 days at 7pm', { kind: 'days', every: 3, at: { hour: 19, minute: 0 } }],
        ['every 2 weeks on fri at 17:00', { kind: 'weeks', every: 2, weekday: 5, at: { hour: 17, minute: 0 } }],
        [
            '0 9 * * 1-5',
            { kind: 'cron', times: { kind: 'at', times: [{ hour: 9, minute: 0 }] }, weekdays: [1, 2, 3, 4, 5] },
        ],
        ['@monthly', { kind: 'cron', times: { kind: 'at', times: [{ hour: 0, minute: 0 }] }, monthDays: [1] }],
        ['*/15 * * 6-8 *', { kind: 'cron', times: { kind: 'step', minutes: 15 }, months: [6, 7, 8] }],
        ['30 * * * *', { kind: 'cron', times: { kind: 'hourly', minute: 30 } }],
        ['*/15 9-17 * * 1-5', { kind: 'cron-text', cron: '*/15 9-17 * * 1-5' }],
        ['sometimes', { kind: 'text', text: 'sometimes' }],
    ];
    for (const [text, words] of cases) {
        expect(cadenceWords(text), text).toEqual(words);
    }
});

it('keeps the English field in the API as it was, with the structured words beside it', async () => {
    const schedule = { id: 's1', cadence: '0 9 * * 1-5', timezone: 'Europe/Madrid', status: 'paused' };
    const sources = {
        schedules: { find: async () => schedule },
        goals: { byTask: async () => undefined },
        approvals: { capabilities: () => [], policies: async () => [] },
        jobs: { scheduleRuns: async () => [] },
        store: { taskRuns: async () => ({ runs: [], more: false }) },
        runner: { turnsBetween: async () => [] },
        board: { filings: { byCause: async () => [] }, issues: { titlesById: async () => new Map() } },
    } as unknown as ScheduleViewSources;
    const detail = await scheduleDetailView(sources, 'u-ada', 's1');
    expect(detail.cadenceText).toBe('Every weekday at 09:00');
    expect(detail.cadenceWords).toEqual(cadenceWords('0 9 * * 1-5'));
    // Byte for byte as before: an old client reads only `cadenceText`.
    expect(JSON.stringify(detail.cadenceText)).toBe('"Every weekday at 09:00"');
});

/** What `parseCadence` stores for `text`, or undefined when it isn't a cadence. */
const stored = (text: string) => {
    try {
        return parseCadence(text).text;
    } catch {
        return undefined;
    }
};

describe('the cadence as written (the Schedules list, a goal’s line, the Scheduled panel)', () => {
    const english = notation('en-US');

    it('is the stored text in en-US, byte for byte, for every phrase', () => {
        const phrases = CASES.map(stored).filter((text) => text && parseCadence(text).kind !== 'cron');
        expect(phrases.length).toBeGreaterThan(20);
        for (const text of phrases as string[]) {
            expect(cadencePhrase(text), text).not.toBeNull();
            expect(english(text), text).toBe(text);
        }
        for (const text of [
            'every 1 minute',
            'every 15 minutes',
            'every 1000 minutes',
            'every hour',
            'every 6 hours',
            'every hour at :05',
            'every 2 hours at :30',
            'every 3 hours at 09:15',
            'every day',
            'every day at 00:00',
            'every day at 09:00',
            'every 3 days at 19:00',
            'every week',
            'every week on sunday',
            'every week on monday at 08:30',
            'every 2 weeks on friday at 17:00',
            'every 3 weeks at 06:45',
        ]) {
            expect(Buffer.from(english(text)).equals(Buffer.from(text)), text).toBe(true);
        }
    });

    it('has no words for a cron, nor for text that isn’t the normalized phrase: they show as stored', () => {
        for (const text of ['0 9 * * 1-5', '*/15 * * * *', '@daily', '*/15 9-17 * * 1-5', 'daily at 9am']) {
            expect(cadencePhrase(text), text).toBeNull();
        }
        expect(cadencePhrase('every monday')).toBeNull();
        expect(cadencePhrase('every week on monday')).toEqual({ kind: 'weeks', every: 1, weekday: 1 });
        // Not escaped here: React escapes it in the page; the bytes are as stored.
        expect(cadencePhrase('A<b & *c_d*')).toBeNull();
        expect(english('A<b & *c_d*')).toBe('A<b & *c_d*');
        expect(english('0 9 * * 1-5')).toBe('0 9 * * 1-5');
    });

    // Test markers, not a translation: they only show which locale's key was read.
    const MARKED = {
        notation: {
            'days-at_one': '[x] days-at {{time}}',
            'days-at_other': '[x] days-at {{count}} {{time}}',
            'weeks-on_one': '[x] weeks-on {{day}}',
            'weeks-on_other': '[x] weeks-on {{count}} {{day}}',
            day: { monday: '[x] mon' },
        },
    };

    it('falls back to en-US, key by key, for what a locale lacks, never a raw key', () => {
        const marked = notation('es-419', { 'es-419': MARKED });
        expect(marked('every day at 09:00')).toBe('[x] days-at 09:00');
        expect(marked('every 3 days at 07:00')).toBe('[x] days-at 3 07:00');
        expect(marked('every week on monday')).toBe('[x] weeks-on [x] mon');
        // No `notation.day.friday` nor `notation.weeks-on-at`: en-US's, with the time kept.
        expect(marked('every 2 weeks on friday')).toBe('[x] weeks-on 2 friday');
        expect(marked('every 2 weeks on friday at 17:00')).toBe('every 2 weeks on friday at 17:00');
        expect(marked('every 15 minutes')).toBe('every 15 minutes');
        for (const text of CASES.map(stored).filter(Boolean) as string[]) {
            expect(marked(text), text).not.toMatch(/schedules\.cadence|notation\./);
        }
        // A locale with none of it reads en-US's.
        expect(notation('es-419')('every day at 09:00')).toBe('every day at 09:00');
    });

    it('gives two readers each their own words for the same schedule', () => {
        const text = 'every week on monday';
        expect(notation('en-US')(text)).toBe('every week on monday');
        expect(notation('es-419', { 'es-419': MARKED })(text)).toBe('[x] weeks-on [x] mon');
    });

    it('renders every phrase in en-XA, the pseudo-locale, from its dictionary', () => {
        const pseudo = notation('en-XA', { 'en-XA': pseudoDictionary(ENGLISH) });
        for (const text of CASES.map(stored).filter((text) => text && cadencePhrase(text)) as string[]) {
            const said = pseudo(text);
            expect(said, text).not.toBe(text);
            expect(said, text).not.toMatch(/schedules\.cadence|notation\./);
        }
    });

    it('is sent by GET /api/schedules only, beside the stored cadence; the socio’s list is unchanged', async () => {
        const view = (id: string, cadence: string | null) => ({ id, cadence }) as ScheduleView;
        const listed = [
            view('s1', 'every day at 09:00'),
            view('s2', '0 9 * * 1-5'),
            view('s3', 'A<b & *c_d*'),
            view('s4', null),
        ];
        const goals = [{ id: 'G-1', cadence: 'every 2 weeks on friday at 17:00' } as GoalView];
        const sources = {
            schedules: {
                list: async () => listed,
                settings: { minIntervalMs: 900_000, maxActivePerUser: 20 },
                counts: async () => ({}),
            },
            goals: { list: async () => goals },
            jobs: {
                list: async () => [],
                settings: { maxTimeoutSeconds: 60, concurrency: 1, maxJobsPerUser: 5 },
                counts: async () => ({}),
            },
            store: { activeScheduleCount: async () => 1 },
        } as unknown as Parameters<typeof schedulesView>[0];
        const state = await schedulesView(sources, { id: 'u-ada', role: 'member' } as never);
        expect(state.schedules.map((item) => [item.cadence, item.cadencePhrase])).toEqual([
            ['every day at 09:00', { kind: 'days', every: 1, at: { hour: 9, minute: 0 } }],
            ['0 9 * * 1-5', null],
            ['A<b & *c_d*', null],
            [null, null],
        ]);
        expect(state.goals[0]!.cadencePhrase).toEqual({
            kind: 'weeks',
            every: 2,
            weekday: 5,
            at: { hour: 17, minute: 0 },
        } satisfies CadencePhraseWords);
        // What `schedule_list` and `goal_list` answer a socio stays as it was.
        expect(listed.every((item) => !('cadencePhrase' in item))).toBe(true);
        expect('cadencePhrase' in goals[0]!).toBe(false);
    });
});
