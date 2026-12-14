import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import type { GoalView, ScheduleView } from '@socio/shared/schedule-types';
import type { Conversation, Dot, DotRun, State } from '@socio/shared/types';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { say, SOCIO, type Translate, type Words } from '../../src/i18n/words';
import {
    SOCIO_ARCHIVED,
    SOCIO_MISSING,
    SOCIO_RUNS_FAILED,
    SOCIO_RUNS_LOADING,
    SOCIO_RUNS_NAV,
    SOCIO_RUNS_OFFLINE,
    SOCIO_SCHEDULES_NAV,
    SOCIO_START_CHAT,
    type SocioPageRow,
    type SocioPageView,
    type SocioRuns,
    socioPage,
    socioShowAll,
    socioShowAllLabel,
    socioStartChatLabel,
    socioStatusLine,
} from '../../src/shell/socio';

// Mobile i18n wave: a socio's page (screens/socio.tsx, shell/socio.ts). Every word the page says is a
// line: `app.socio` keys, and the web's own where its DotHome says the same words with the same
// meaning (`chat.dot-home`, `schedules.plans`, `shell.dot-state`, `shell.home`, `app.chat`'s untitled
// chat, `modules` for the footers' pages). A socio's name and instructions, and a chat's, task's,
// goal's or schedule's title, are data and stay as they are; so is a schedule's cadence, the
// server's words. In en-US the page says exactly what it said before.

const locales = join(import.meta.dirname, '../../../../packages/i18n/locales');
const src = join(import.meta.dirname, '../../src');

const read = (locale: string, ns: string) =>
    JSON.parse(readFileSync(join(locales, locale, `${ns}.json`), 'utf8')) as Dictionary;

/** Every leaf of a dictionary, as its dotted key. */
function leaves(dictionary: Dictionary, prefix = ''): Map<string, string> {
    const found = new Map<string, string>();
    for (const [key, value] of Object.entries(dictionary)) {
        const at = prefix === '' ? key : `${prefix}.${key}`;
        if (typeof value === 'string') {
            found.set(at, value);
        } else {
            for (const [deep, words] of leaves(value, at)) {
                found.set(deep, words);
            }
        }
    }
    return found;
}

const translate = (locale: string, bundled = BUNDLED): Translate => {
    const { i18n } = createAppI18n(locale, bundled);
    return (key, options) => i18n.t(key, options as never) as unknown as string;
};
const en = translate('en-US');
const sayEn = (line: Words | string | null) => (line === null || typeof line === 'string' ? line : say(en, line));

const MIN = 60_000;
const DAY = 1440 * MIN;
const NOW = Date.UTC(2026, 10, 19, 15, 0);

/** The English the page said before this wave (shell/schedules.ts's relativeTime and scheduleTime). */
const OLD_DATE = (at: number) => new Date(at).toLocaleDateString('en-US');
const OLD_TIME = (at: number) =>
    new Date(at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' } as const);

const dot = (fields: Partial<Dot> = {}) =>
    ({ id: 'd1', name: 'Sebas', instructions: 'Be helpful.', createdAt: 1, ...fields }) as Dot;

const chat = (id: string, fields: Partial<Conversation> = {}) =>
    ({ id, dotId: 'd1', title: `Chat ${id}`, createdAt: NOW - 10 * MIN, ...fields }) as Conversation;

const run = (runId: string, fields: Partial<DotRun> = {}): DotRun => ({
    runId,
    threadId: 'c1',
    title: 'Weekly digest',
    status: 'finished',
    source: 'web',
    startedAt: NOW - 5 * MIN,
    finishedAt: NOW - 4 * MIN,
    ...fields,
});

const ROOMS_ON = { paused: false, rooms: { enabled: true } };

/** A page with every kind of row and line in it. */
function fullPage(fields: Partial<Parameters<typeof socioPage>[0]> = {}): SocioPageView {
    const view = socioPage({
        socioId: 'd1',
        dots: [dot()],
        state: {
            settings: ROOMS_ON,
            tasks: [
                { id: 't1', dotId: 'd1', status: 'running', title: '', prompt: '' },
                {
                    id: 't2',
                    dotId: 'd1',
                    status: 'paused',
                    title: 'Digest',
                    prompt: 'x',
                    cadence: 'every week',
                    nextRunAt: NOW + 60 * MIN,
                },
            ],
        } as unknown as Pick<State, 'settings' | 'tasks'>,
        chats: [
            chat('untitled', { title: '  ', createdAt: NOW - 30 * 1000 }),
            chat('team', { team: true, createdAt: NOW - 2 * MIN }),
            chat('room', { kind: 'room', createdAt: NOW - 3 * MIN }),
            chat('hours', { createdAt: NOW - 3 * 60 * MIN }),
            chat('old', { archivedAt: NOW - 2 * DAY, createdAt: NOW - 3 * DAY }),
            chat('older', { archivedAt: NOW - 3 * DAY, createdAt: NOW - 4 * DAY }),
            chat('oldest', { archivedAt: NOW - 4 * DAY, createdAt: NOW - 5 * DAY }),
            chat('ancient', { archivedAt: NOW - 5 * DAY, createdAt: NOW - 6 * DAY }),
        ],
        runs: {
            kind: 'ok',
            runs: [
                run('now', { status: 'running', title: null as never, startedAt: NOW - 20 * 1000 }),
                run('minutes', { status: 'running', startedAt: NOW - 7 * MIN }),
                run('hours', { status: 'running', startedAt: NOW - 2 * 60 * MIN }),
                run('date', { status: 'running', startedAt: NOW - 2 * DAY }),
                run('finished', { startedAt: NOW - 20 * 1000 }),
                run('failed', { status: 'failed' }),
                run('stopped', { status: 'stopped', startedAt: NOW - 4 * 60 * MIN }),
                run('interrupted', { status: 'interrupted', startedAt: NOW - 3 * DAY }),
            ],
        },
        schedules: [
            {
                id: 's1',
                title: 'Morning brief',
                dotId: 'd1',
                status: 'scheduled',
                cadence: 'every day at 09:00',
                nextRunAt: NOW + 30 * MIN,
            } as ScheduleView,
            { id: 's2', title: 'Once', dotId: 'd1', status: 'scheduled', cadence: null, nextRunAt: null } as never,
        ],
        goals: [
            {
                id: 'G-1',
                dotId: 'd1',
                title: 'Ship the app',
                status: 'paused',
                scheduleId: 'goal-s',
                nextRunAt: NOW + 60 * MIN,
            } as GoalView,
        ],
        now: NOW,
        ...fields,
    });
    if (view === null) {
        throw new Error('no page');
    }
    return view;
}

const emptyPage = (runs: SocioRuns, fields: Partial<Dot> = {}) =>
    socioPage({
        socioId: 'd1',
        dots: [dot(fields)],
        state: { settings: { paused: false }, tasks: [] } as unknown as Pick<State, 'settings' | 'tasks'>,
        chats: [],
        runs,
        schedules: [],
        goals: [],
        now: NOW,
    })!;

const section = (view: SocioPageView, id: string) => view.sections.find((one) => one.id === id)!;
const rowsIn = (view: SocioPageView, id: string, t: Translate = en) =>
    section(view, id).rows.map((row) => rowWords(row, t));
const rowWords = (row: SocioPageRow, t: Translate = en) => {
    const words = (line: Words | string) => (typeof line === 'string' ? line : say(t, line));
    return [
        words(row.title),
        row.detail === null ? null : words(row.detail),
        row.accessibilityLabel.map(words).join(', '),
    ];
};

/** Every line of a page, nested ones included (`Words` inside another's values). */
function linesOf(value: unknown, found: Words[] = []): Words[] {
    if (Array.isArray(value)) {
        for (const item of value) {
            linesOf(item, found);
        }
    } else if (typeof value === 'object' && value !== null) {
        if (
            typeof (value as Words).key === 'string' &&
            (value as Words).key.includes(':') &&
            Object.keys(value).every((name) => name === 'key' || name === 'values')
        ) {
            found.push(value as Words);
        }
        for (const inner of Object.values(value)) {
            linesOf(inner, found);
        }
    }
    return found;
}

/** Every line the page and its screen can say. */
function everyLine(): Words[] {
    const full = fullPage();
    const working = fullPage({ state: { settings: ROOMS_ON, tasks: [] } as never });
    const views = [
        full,
        working,
        fullPage({ expanded: new Set(['chats', 'archived']) }),
        emptyPage({ kind: 'ok', runs: [] }),
        emptyPage({ kind: 'loading' }),
        emptyPage({ kind: 'offline' }),
        emptyPage({ kind: 'failed' }),
        emptyPage({ kind: 'ok', runs: [] }, { archivedAt: NOW, instructions: '' }),
        fullPage({ state: { settings: { paused: true }, tasks: [] } as never }),
    ];
    const lines = views.flatMap((view) => [
        ...linesOf(view),
        socioStatusLine(view),
        ...view.sections.flatMap((one) => [socioShowAll(one), socioShowAllLabel(one)]),
    ]);
    return [
        ...lines,
        SOCIO_START_CHAT,
        socioStartChatLabel('Sebas'),
        SOCIO_ARCHIVED,
        SOCIO_MISSING,
        SOCIO_SCHEDULES_NAV,
        SOCIO_RUNS_NAV,
    ];
}

/** The web's keys the page says, each with its en-US words (the same as the page's English before). */
const REUSED: Readonly<Record<string, string>> = {
    'chat.dot-home:archived.banner':
        'This socio is archived. You can read its chats and history; it no longer answers.',
    'chat.dot-home:team': 'Team',
    'chat.dot-home:room': 'Room',
    'chat.dot-home:columns.now': 'Now',
    'chat.dot-home:chats.title': 'Chats',
    'chat.dot-home:panels.archived': 'Archived chats',
    'chat.dot-home:panels.recent': 'Recent turns',
    'chat.dot-home:run.failed': 'Failed',
    'chat.dot-home:run.stopped': 'Stopped',
    'chat.dot-home:run.interrupted': 'Interrupted',
    'schedules.plans:scheduled.title': 'Scheduled',
    'schedules.plans:scheduled.paused': 'Paused',
    'shell.dot-state:idle': 'Idle',
    'shell.dot-state:working': 'Working',
    'shell.dot-state:paused': 'Paused',
    'shell.home:ready': 'Ready when you are.',
    'app.chat:list.untitled': 'New chat',
    'modules:nav.schedules': 'Schedules',
    'modules:title.runs': 'Runs',
};

/** A key without its plural or context suffix, as its note names it. */
const base = (key: string) => key.replace(/_(one|other|archived|doing)$/, '');

describe('a socio’s page in en-US', () => {
    it('says what it said before, word for word', () => {
        const view = fullPage();
        expect(view.name).toBe('Sebas');
        expect(sayEn(view.description)).toBe('Be helpful.');
        // Its running task has no title or prompt to say what it is doing; a turn's untitled chat does.
        expect(sayEn(socioStatusLine(view))).toBe('Working');
        expect(say(en, view.accessibilityLabel)).toBe('Sebas, Working');
        const turn = fullPage({ state: { settings: ROOMS_ON, tasks: [] } as never });
        expect(sayEn(socioStatusLine(turn))).toBe('Working on “New chat”');
        expect(say(en, turn.accessibilityLabel)).toBe('Sebas, Working: New chat');
        expect(view.sections.map((one) => say(en, one.title))).toEqual([
            'Now',
            'Chats',
            'Archived chats',
            'Scheduled',
            'Recent turns',
        ]);
        expect(rowsIn(view, 'now')).toEqual([
            ['Scheduled task', 'Scheduled task · Running', 'Scheduled task, scheduled task, running'],
            ['New chat', 'Running · started just now', 'New chat, Running · started just now'],
            ['Weekly digest', 'Running · started 7m ago', 'Weekly digest, Running · started 7m ago'],
            ['Weekly digest', 'Running · started 2h ago', 'Weekly digest, Running · started 2h ago'],
            [
                'Weekly digest',
                `Running · started ${OLD_DATE(NOW - 2 * DAY).toLowerCase()}`,
                `Weekly digest, Running · started ${OLD_DATE(NOW - 2 * DAY).toLowerCase()}`,
            ],
        ]);
        expect(rowsIn(view, 'chats')).toEqual([
            ['New chat', 'Just now', 'New chat, Just now'],
            ['Chat team', 'Team', 'Chat team, Team'],
            ['Chat room', 'Room', 'Chat room, Room'],
        ]);
        expect(rowsIn(fullPage({ expanded: new Set(['chats']) }), 'chats')[3]).toEqual([
            'Chat hours',
            '3h ago',
            'Chat hours, 3h ago',
        ]);
        expect(rowsIn(view, 'archived')[0]).toEqual([
            'Chat old',
            OLD_DATE(NOW - 2 * DAY),
            `Chat old, ${OLD_DATE(NOW - 2 * DAY)}`,
        ]);
        const chats = section(view, 'chats');
        const archived = section(view, 'archived');
        expect([chats.more, archived.more]).toEqual([1, 1]);
        expect([say(en, socioShowAll(chats)), say(en, socioShowAllLabel(chats))]).toEqual([
            'Show all (1 more)',
            'Show all chats, 1 more',
        ]);
        expect(say(en, socioShowAllLabel(archived))).toBe('Show all archived chats, 1 more');
        expect(say(en, socioShowAll({ more: 7 }))).toBe('Show all (7 more)');
        expect(say(en, socioShowAllLabel({ id: 'archived', more: 7 }))).toBe('Show all archived chats, 7 more');
        // No grouping separator, as the template literal said it: "1000", not "1,000".
        expect(say(en, socioShowAll({ more: 1000 }))).toBe('Show all (1000 more)');
        expect(say(en, socioShowAllLabel({ id: 'chats', more: 1000 }))).toBe('Show all chats, 1000 more');
        expect(say(en, socioShowAllLabel({ id: 'archived', more: 12345 }))).toBe('Show all archived chats, 12345 more');
        expect(rowsIn(view, 'scheduled')).toEqual([
            ['Ship the app', 'Goal · Paused', 'Ship the app, Goal · Paused'],
            [
                'Morning brief',
                `Every day at 09:00 · Next run ${OLD_TIME(NOW + 30 * MIN)}`,
                `Morning brief, Every day at 09:00 · Next run ${OLD_TIME(NOW + 30 * MIN)}`,
            ],
            ['Once', 'Not scheduled', 'Once, Not scheduled'],
            ['Digest', 'Every week · Paused', 'Digest, Every week · Paused'],
        ]);
        expect(rowsIn(view, 'recent')).toEqual([
            ['Weekly digest', 'Just now', 'Weekly digest, Just now'],
            ['Weekly digest', 'Failed · 5m ago', 'Weekly digest, Failed · 5m ago'],
            ['Weekly digest', 'Stopped · 4h ago', 'Weekly digest, Stopped · 4h ago'],
            [
                'Weekly digest',
                `Interrupted · ${OLD_DATE(NOW - 3 * DAY)}`,
                `Weekly digest, Interrupted · ${OLD_DATE(NOW - 3 * DAY)}`,
            ],
        ]);
        expect(rowWords(section(view, 'scheduled').footer!)).toEqual(['All schedules', null, 'All schedules']);
        expect(rowWords(section(view, 'recent').footer!)).toEqual(['All runs', null, 'All runs']);
    });

    it('says its empty sections, the turns’ reads, the archived socio’s and the missing one’s as before', () => {
        const idle = emptyPage({ kind: 'ok', runs: [] });
        expect(sayEn(socioStatusLine(idle))).toBe('Idle');
        expect(say(en, idle.accessibilityLabel)).toBe('Sebas, Idle');
        expect(idle.sections.map((one) => say(en, one.empty))).toEqual([
            'Nothing running',
            'Your chats with Sebas will live here',
            'Chats you archive wait here',
            'Nothing scheduled',
            'No turns yet',
        ]);
        for (const [runs, words] of [
            [{ kind: 'loading' }, 'Loading its turns…'],
            [{ kind: 'offline' }, 'Its turns show once you’re online.'],
            [{ kind: 'failed' }, 'Couldn’t load its turns.'],
        ] as const) {
            const view = emptyPage(runs);
            expect([say(en, section(view, 'now').empty), say(en, section(view, 'recent').empty)]).toEqual([
                words,
                words,
            ]);
        }
        expect([SOCIO_RUNS_LOADING, SOCIO_RUNS_OFFLINE, SOCIO_RUNS_FAILED].map((line) => say(en, line))).toEqual([
            'Loading its turns…',
            'Its turns show once you’re online.',
            'Couldn’t load its turns.',
        ]);
        const archived = emptyPage({ kind: 'ok', runs: [] }, { archivedAt: NOW, instructions: ' ' });
        expect(say(en, section(archived, 'chats').empty)).toBe('No active chats');
        expect(sayEn(archived.description)).toBe('Ready when you are.');
        const paused = socioPage({
            socioId: 'd1',
            dots: [dot()],
            state: { settings: { paused: true }, tasks: [] } as never,
            chats: [],
            runs: { kind: 'loading' },
            schedules: [],
            goals: [],
            now: NOW,
        })!;
        expect(sayEn(socioStatusLine(paused))).toBe('Paused');
        expect(say(en, SOCIO_ARCHIVED)).toBe(
            'This socio is archived. You can read its chats and history; it no longer answers.',
        );
        expect(say(en, SOCIO_MISSING)).toBe(
            'This socio isn’t here. It may have been archived for you, or it isn’t yours.',
        );
        expect([say(en, SOCIO_START_CHAT), say(en, socioStartChatLabel('Sebas'))]).toEqual([
            'Start a chat',
            'Start a chat with Sebas',
        ]);
        expect([say(en, SOCIO_SCHEDULES_NAV), say(en, SOCIO_RUNS_NAV)]).toEqual(['Schedules', 'Runs']);
    });

    it('keeps names, instructions and titles as they are, never through a key', () => {
        const view = fullPage({
            dots: [dot({ name: 'A<b & *c_d*', instructions: 'Be {{brief}}.' })],
            state: { settings: ROOMS_ON, tasks: [] } as never,
        });
        expect(view.description).toBe('Be {{brief}}.');
        expect(say(en, section(emptyPage({ kind: 'ok', runs: [] }, { name: 'A<b & *c_d*' }), 'chats').empty)).toBe(
            'Your chats with A<b & *c_d* will live here',
        );
        expect(say(en, view.accessibilityLabel)).toBe('A<b & *c_d*, Working: New chat');
        expect(say(en, socioStartChatLabel('A<b & *c_d*'))).toBe('Start a chat with A<b & *c_d*');
    });
});

describe('a socio’s page’s keys', () => {
    it('names only keys en-US has, and says every key of app.socio', () => {
        const said = new Set(everyLine().map((line) => line.key));
        const english = leaves(read('en-US', SOCIO));
        const ours = [...said].filter((key) => key.startsWith(`${SOCIO}:`)).map((key) => key.slice(SOCIO.length + 1));
        for (const key of ours) {
            expect(
                [...english.keys()].some((leaf) => base(leaf) === key),
                key,
            ).toBe(true);
        }
        expect([...new Set([...english.keys()].map(base))].sort()).toEqual([...new Set(ours)].sort());
        // Everything else it says is one of the web's keys, pinned below.
        expect([...said].filter((key) => !key.startsWith(`${SOCIO}:`)).sort()).toEqual(Object.keys(REUSED).sort());
    });

    it('reuses the web’s keys only where the English is the page’s own, and fails if one goes', () => {
        for (const [key, words] of Object.entries(REUSED)) {
            const [ns, path] = key.split(':') as [string, string];
            expect(leaves(read('en-US', ns)).get(path), key).toBe(words);
            expect(en(key), key).toBe(words);
        }
    });

    it('has a translator note for every key', () => {
        const notes = JSON.parse(readFileSync(join(locales, '../notes', `${SOCIO}.json`), 'utf8')) as Record<
            string,
            string
        >;
        expect(Object.keys(notes).sort()).toEqual(
            [...new Set([...leaves(read('en-US', SOCIO)).keys()].map(base))].sort(),
        );
    });

    it('en-XA: every line is said, with no raw key and no English left', () => {
        const t = translate('en-XA');
        const offenders = everyLine()
            .filter((line) => {
                const words = say(t, line);
                return (
                    words === say(en, line) ||
                    /\b(app\.socio|chat\.dot-home|schedules\.plans|shell\.\w+|modules):/.test(words)
                );
            })
            .map((line) => `${line.key}: ${say(t, line)}`);
        expect(offenders).toEqual([]);
        // A row's title stays the data it is.
        expect(rowsIn(fullPage(), 'chats', t)[1]?.[0]).toBe('Chat team');
    });

    it('falls back to en-US key by key in a locale that lacks one, never the raw key', () => {
        const SPANISH = {
            [SOCIO]: { 'start-chat': 'Iniciar un chat', now: { empty: 'Nada en curso' } },
            'chat.dot-home': { columns: { now: 'Ahora' } },
        };
        const t = translate('es-419', { ...BUNDLED, 'es-419': SPANISH as Record<string, Dictionary> });
        const idle = emptyPage({ kind: 'ok', runs: [] });
        expect(say(t, SOCIO_START_CHAT)).toBe('Iniciar un chat');
        expect(say(t, section(idle, 'now').title)).toBe('Ahora');
        expect(say(t, section(idle, 'now').empty)).toBe('Nada en curso');
        // Missing in es-419: en-US's words, never `app.socio:…`.
        expect(say(t, section(idle, 'recent').empty)).toBe('No turns yet');
        expect(say(t, section(idle, 'recent').title)).toBe('Recent turns');
        expect(say(t, socioStartChatLabel('Sebas'))).toBe('Start a chat with Sebas');
        expect(say(t, SOCIO_ARCHIVED)).toBe(REUSED['chat.dot-home:archived.banner']);
        expect(rowsIn(fullPage(), 'recent', t)[1]).toEqual([
            'Weekly digest',
            'Failed · 5m ago',
            'Weekly digest, Failed · 5m ago',
        ]);
    });
});

describe('a socio’s page’s source', () => {
    it('holds no English of its own and no TODO of this wave', () => {
        const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
        for (const file of ['shell/socio.ts', 'screens/socio.tsx']) {
            const code = withoutComments(readFileSync(join(src, file), 'utf8'));
            const strings = [
                ...(code.match(/'[A-Z][a-z]+[ ,.:!?…][^']*'/g) ?? []),
                ...(code.match(/'[A-Z][a-z]{2,}'/g) ?? []),
                ...(code.match(/`[^`]*[A-Za-z]{2} [^`]*\$\{[^`]*`/g) ?? []),
                ...(code.match(/`\$\{[^`]*\}[ ,·][^`]*`/g) ?? []),
                ...(code.match(/>\s*[A-Z][a-z]+[^<{]*</g) ?? []),
            ];
            expect(strings, file).toEqual([]);
        }
        const screen = readFileSync(join(src, 'screens/socio.tsx'), 'utf8');
        expect(screen).toContain('moreItemAction(MODULE_IDS.schedules, say(SOCIO_SCHEDULES_NAV))');
        expect(screen).toContain('moreItemAction(MODULE_IDS.runs, say(SOCIO_RUNS_NAV))');
        const files: string[] = [];
        const walk = (dir: string) => {
            for (const entry of readdirSync(dir, { withFileTypes: true })) {
                const at = join(dir, entry.name);
                if (entry.isDirectory()) {
                    walk(at);
                } else if (/\.tsx?$/.test(entry.name)) {
                    files.push(at);
                }
            }
        };
        walk(src);
        for (const file of files) {
            expect(readFileSync(file, 'utf8'), file).not.toContain('TODO(i18n wave socio page)');
        }
    });
});
