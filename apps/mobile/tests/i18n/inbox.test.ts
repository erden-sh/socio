import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import type { ApprovalView } from '@socio/shared/approvals';
import type { InAppNotice } from '@socio/shared/notifications';
import type { RoomInvite } from '@socio/shared/rooms/rooms';

import { ACTIONS } from '../../src/chat/long-press';
import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import {
    INBOX,
    inbox,
    type Line,
    MODULE_NAMES,
    say,
    SETTINGS,
    SHELL,
    type Translate,
    type Words,
} from '../../src/i18n/words';
import { MORE_ITEMS, moreRows } from '../../src/navigation/tabs';
import { inboxApprovals, OPENS_REQUEST, SEE_ALL } from '../../src/shell/approvals';
import { UPDATE_DISMISS_LINE, updateBannerCopy } from '../../src/shell/client-update';
import {
    inboxView,
    NOTIFICATIONS_OFF,
    NOTIFICATIONS_OFF_HINT,
    OPENS_PAGE,
    pageConflictRows,
    PAGES_CHANGED,
    SECTION_TITLES,
    UNTITLED_NOTICE,
} from '../../src/shell/inbox';
import { MODULES, moduleLine, moduleNavLine, moduleTitleLine } from '../../src/shell/modules';
import { ACCOUNT_LINE, accountLabel, LATER_LINE, WORKSPACE_LINE } from '../../src/shell/more';
import { INVITES_TITLE, inviteDetail, invitedLine, inviteRows, SHOWS_INVITE } from '../../src/shell/room-invites';
import { EXPIRED_LINE, RECONNECTING_LINE, SIGN_IN_LINE, UPDATE_NEEDED_LINE } from '../../src/shell/session';
import { type StatusInput, statusBanners } from '../../src/shell/status-banners';
import type { PageConflict } from '../../src/sync/page-conflicts';

// Mobile i18n wave 6: what needs the person (the Inbox's sections at the top of Chats, the pages
// changed elsewhere at the top of Spaces, the room invites on Home), the More tab's rows and the
// status banners over every screen say their lines through `app.inbox`, `app.shell` and the web's
// `modules` (the features' names). As in waves 2 to 5 the tests run under Node, so a screen
// "renders" as its copy tables and view models said through the app's own i18next instance, and its
// source is read for English left in it.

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

/** The keys this wave added to `app.shell`: More's, the banners' and the shared Not now. */
const SHELL_KEYS = /^(more\.|banners\.|actions\.not-now$)/;

const ENGLISH: Record<string, Map<string, string>> = {
    [INBOX]: leaves(read('en-US', INBOX)),
    [SHELL]: new Map([...leaves(read('en-US', SHELL))].filter(([key]) => SHELL_KEYS.test(key))),
    [MODULE_NAMES]: leaves(read('en-US', MODULE_NAMES)),
};

const PLURALS = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

/** Values for any key's variables: names and texts as data, dates and numbers as numbers. */
const VALUES: Record<string, string | number> = {
    name: 'Ana',
    title: 'Launch',
    line: 'Ana invited you · 3 people in it',
    space: 'Engineering',
    version: '0.2.9',
    date: new Date(2026, 10, 12, 12).getTime(),
    count: 2,
};

/** A leaf key as a line: its base, context and a count when it is a plural form. */
function lineOf(ns: string, leaf: string): Words {
    const [base = '', ...rest] = leaf.split('_');
    const plural = rest.length > 0 && PLURALS.has(rest.at(-1)!) ? rest.pop() : undefined;
    const values: Record<string, string | number> = { ...VALUES };
    if (plural !== undefined) {
        values.count = plural === 'one' ? 1 : 3;
    }
    if (rest.length > 0) {
        values.context = rest.join('_');
    }
    return { key: `${ns}:${base}`, values };
}

const parts = (label: readonly (Line | null | undefined)[]) =>
    label.filter((part): part is Words => typeof part === 'object' && part !== null);

const NOW = new Date(2026, 10, 11, 15, 30).getTime();

const notice = (id: string, title: string, body: string): InAppNotice => ({
    id,
    title,
    body,
    link: '/',
    createdAt: NOW - 60_000,
});

const approval = (id: string): ApprovalView =>
    ({
        id,
        status: 'pending',
        dotName: 'Sebas',
        capability: 'data.create_dataset',
        capabilityLabel: 'Create datasets',
        summary: '',
        createdAt: NOW,
    }) as unknown as ApprovalView;

const invite = (fields: Partial<RoomInvite>): RoomInvite =>
    ({
        roomId: 'room-1',
        title: 'Launch',
        invitedByName: 'Ana',
        role: 'member',
        memberCount: 3,
        invitedAt: 1_000,
        inviteExpiresAt: null,
        disclosure: { text: 'Everyone in the room reads its whole history.', version: 1 },
        ...fields,
    }) as RoomInvite;

const ROOMS_ON = { settings: { rooms: { enabled: true } } } as never;

const INVITES: readonly RoomInvite[] = [
    invite({}),
    invite({ roomId: 'room-2', role: 'admin' }),
    invite({ roomId: 'room-3', invitedByName: null, memberCount: 1 }),
    invite({ roomId: 'room-4', invitedByName: '  ', role: 'admin', memberCount: 1 }),
    invite({ roomId: 'room-5', inviteExpiresAt: new Date(2026, 10, 12, 12).getTime() }),
];

function conflict(id: string, pageId: string, fields: { title?: string; spaceId?: string } = {}): PageConflict {
    const draft = { title: fields.title ?? 'Roadmap', content: 'Mine\n' };
    return {
        id,
        pageId,
        spaceId: fields.spaceId ?? 's1',
        mine: draft,
        theirs: null,
        payload: {} as never,
        createdAt: 1,
    } as PageConflict;
}

const PAGE_ROWS = pageConflictRows(
    [
        conflict('c1', 'p1'),
        conflict('c2', 'p1'),
        conflict('c3', 'p1'),
        conflict('c4', 'p2', { title: '  ' }),
        conflict('c5', 'p3', { spaceId: 'gone' }),
    ],
    (id) => (id === 's1' ? 'Engineering' : null),
);

const STATES: readonly StatusInput[] = [
    { expired: true, outdated: true, recommended: '0.2.9', reconnecting: true },
    { expired: false, outdated: false, recommended: null, reconnecting: true },
];

/** What the Inbox, the Spaces' attention, Home's invites, More and the banners say. */
const SURFACES: readonly Words[] = [
    // The Inbox, at the top of Chats.
    ...Object.values(SECTION_TITLES),
    moduleTitleLine(MODULES.find((entry) => entry.id === 'approvals')!),
    UNTITLED_NOTICE,
    ...inboxView([approval('a1')], [notice('n1', '', 'Sebas finished'), notice('n2', 'Hi', '')], [], [], null, {
        now: NOW,
        notificationsDenied: true,
    }).notices.flatMap((row) => parts(row.label)),
    SEE_ALL,
    OPENS_REQUEST,
    ...[1, 5, 1_234]
        .map((count) => inboxApprovals(Array.from({ length: count }, (_, index) => approval(`a${index}`))))
        .map((view) => view.seeAllLabel),
    NOTIFICATIONS_OFF,
    NOTIFICATIONS_OFF_HINT,
    // The room invites, in the Inbox and on Home, and the sheet's line.
    INVITES_TITLE,
    SHOWS_INVITE,
    ...inviteRows(INVITES, ROOMS_ON).flatMap((row) => parts([row.subtitle, row.accessibilityLabel])),
    ...INVITES.map((item) => inviteDetail(item).line),
    // The pages changed elsewhere, at the top of Spaces.
    PAGES_CHANGED,
    OPENS_PAGE,
    ...PAGE_ROWS.flatMap((row) => parts([row.title, row.subtitle, row.accessibilityLabel])),
    // More.
    ACCOUNT_LINE,
    WORKSPACE_LINE,
    LATER_LINE,
    ...[0, 1, 12].map(accountLabel),
    ...(['admin', 'member', null] as const).flatMap((role) => moreRows(role).map((row) => row.line)),
    // The banners.
    ...STATES.flatMap((state) =>
        statusBanners(state).flatMap((banner) => [
            banner.line,
            ...(banner.action === null ? [] : [banner.action.label]),
        ]),
    ),
];

/** Every leaf key, as a line, so a key only a screen names is said too. */
const EVERY_KEY: readonly Words[] = Object.entries(ENGLISH).flatMap(([ns, keys]) =>
    [...keys.keys()].map((leaf) => lineOf(ns, leaf)),
);

const translate = (locale: string, bundled = BUNDLED): Translate => {
    const { i18n } = createAppI18n(locale, bundled);
    return (key, options) => i18n.t(key, options as never) as unknown as string;
};
const en = translate('en-US');

describe('what needs the person, More and the banners in another language', () => {
    // en-XA is made from en-US, so every line said in it shows whether it went through a key: a line
    // left in English, a raw key or an unfilled variable would show plain.
    const t = translate('en-XA');
    it('en-XA: every line is said, with no raw key and no English left', () => {
        expect(SURFACES.findIndex((line) => line === undefined || line === null)).toBe(-1);
        const offenders: string[] = [];
        for (const line of [...SURFACES, ...EVERY_KEY]) {
            const english = say(en, line);
            const words = say(t, line);
            const raw = [INBOX, SHELL, MODULE_NAMES, SETTINGS].some((ns) => words.includes(`${ns}:`));
            const left = !words.startsWith('[') || words === english;
            const unfilled = /\{\{|\}\}/.test(words);
            if (raw || left || unfilled || words.includes(line.key)) {
                offenders.push(`${line.key} ${JSON.stringify(line.values ?? {})}: ${words}`);
            }
        }
        expect(offenders).toEqual([]);
        expect(inviteRows(INVITES, ROOMS_ON)).toHaveLength(INVITES.length);
        expect(SURFACES.length).toBeGreaterThan(70);
        expect(EVERY_KEY.length).toBeGreaterThan(60);
    });

    it('says the Inbox’s rows as they said before, in en-US', () => {
        const view = inboxView([], [notice('n1', '', 'Sebas finished')], [], [], null, { now: NOW });
        expect(say(en, view.notices[0]!.title as Words)).toBe('Notice');
        expect(parts(view.notices[0]!.label).map((line) => say(en, line))).toEqual(['Notice']);
        const rows = inviteRows(INVITES, ROOMS_ON).map((row) => [
            say(en, row.subtitle!),
            say(en, row.accessibilityLabel),
        ]);
        expect(rows).toContainEqual([
            'Ana invited you as an admin · 3 people in it',
            'Invite to Launch, Ana invited you as an admin · 3 people in it',
        ]);
        expect(rows).toContainEqual([
            'You were invited · 1 person in it',
            'Invite to Launch, You were invited · 1 person in it',
        ]);
        expect(rows).toContainEqual([
            'You were invited as an admin · 1 person in it',
            'Invite to Launch, You were invited as an admin · 1 person in it',
        ]);
        expect(say(en, inviteDetail(INVITES[4]!).line)).toBe('Ana invited you · 3 people in it · until Nov 12');
        expect(
            PAGE_ROWS.map((row) =>
                [row.title, row.subtitle, row.accessibilityLabel].map((line) =>
                    typeof line === 'string' ? line : say(en, line),
                ),
            ),
        ).toEqual([
            [
                'Roadmap',
                'Engineering · 3 versions of yours wait',
                'Roadmap, changed elsewhere, in Engineering, 3 versions of yours wait',
            ],
            ['Untitled page', 'Engineering', 'Untitled page, changed elsewhere, in Engineering'],
            ['Roadmap', 'A Space', 'Roadmap, changed elsewhere, in A Space'],
        ]);
        expect(say(en, NOTIFICATIONS_OFF)).toBe('Notifications are off');
        expect(say(en, NOTIFICATIONS_OFF_HINT)).toBe('Turn them on in your phone’s Settings to hear from your socios.');
    });

    it('says More’s rows by the web’s names of the features, per role', () => {
        expect(moreRows('admin').map((row) => say(en, row.line))).toEqual([
            'Approvals',
            'Scheduled & activity',
            'Schedules',
            'Memories',
            'Media',
            'Learning',
            'Runs',
            'Settings & setup',
        ]);
        expect(moreRows('member').find((row) => row.id === 'learning')!.line.key).toBe('modules:member-title.learning');
        expect(say(en, accountLabel(0))).toBe('Account');
        expect(say(en, accountLabel(3))).toBe('Account, 3 unsent');
        expect(moreRows('member').every((row) => say(t, row.line).startsWith('['))).toBe(true);
    });

    it('keeps every module’s line a key of the web’s `modules` namespace, for each role', () => {
        // Their en-US words are held to the web's in tests/shell/module-table.test.ts and to the
        // English the phone said before in tests/i18n/module-pages.test.ts.
        for (const entry of MODULES) {
            for (const admin of [true, false]) {
                expect(moduleLine(entry, admin).key, entry.id).toMatch(/^modules:(title|member-title)\.[a-z-]+$/);
                expect(moduleNavLine(entry, admin).key, entry.id).toMatch(
                    /^modules:(title|member-title|nav)\.[a-z-]+$/,
                );
                expect(say(en, moduleNavLine(entry, admin)), entry.id).not.toContain('modules:');
            }
        }
        expect(MORE_ITEMS.length).toBe(10);
    });
});

describe('Intl in the Inbox’s words', () => {
    it('formats counts through Intl, with plurals', () => {
        expect(say(en, inboxApprovals([approval('a')]).seeAllLabel)).toBe('See all approvals, 1 waiting');
        const many = inboxApprovals(Array.from({ length: 1_234 }, (_, index) => approval(`a${index}`)));
        expect(say(en, many.seeAllLabel)).toBe('See all approvals, 1,234 waiting');
        expect(say(en, invitedLine({ invitedByName: 'Ana', role: 'member', memberCount: 1_500 }))).toBe(
            'Ana invited you · 1,500 people in it',
        );
        expect(say(en, accountLabel(1_000))).toBe('Account, 1,000 unsent');
    });

    it('says an invite’s last day through Intl', () => {
        const until = (locale: string) => say(translate(locale), inviteDetail(INVITES[4]!).line);
        expect(until('en-US')).toMatch(/until Nov 12$/);
        expect(until('en-XA')).toMatch(/Nov 12/);
    });
});

describe('the banners', () => {
    it('map the workspace’s state to keys, in order, never a server’s words', () => {
        const all = statusBanners(STATES[0]!);
        expect(all.map((banner) => banner.id)).toEqual(['session-expired', 'update-needed', 'update-recommended']);
        expect(all.map((banner) => banner.line)).toEqual([EXPIRED_LINE, UPDATE_NEEDED_LINE, updateBannerCopy('0.2.9')]);
        expect(all.map((banner) => banner.action)).toEqual([
            { kind: 'sign-in', label: SIGN_IN_LINE },
            null,
            { kind: 'dismiss', label: UPDATE_DISMISS_LINE },
        ]);
        expect(statusBanners(STATES[1]!)).toEqual([
            { id: 'reconnecting', tone: 'warning', line: RECONNECTING_LINE, action: null },
        ]);
        expect(statusBanners({ expired: false, outdated: false, recommended: null, reconnecting: false })).toEqual([]);
        expect(all.map((banner) => say(en, banner.line))).toEqual([
            'Sign in again to send and get new messages.',
            'This workspace needs a server update before you can send from the app. You can still read everything.',
            'Socio 0.2.9 is ready. Update when you can.',
        ]);
        expect(say(en, RECONNECTING_LINE)).toBe('Reconnecting…');
        // Not now is the shared button, the same key as the other shared actions.
        expect(UPDATE_DISMISS_LINE).toEqual(ACTIONS.notNow);
        for (const banner of all) {
            expect(banner.line.key.startsWith(`${SHELL}:`)).toBe(true);
        }
    });
});

/** A sparse es-419, as an exported translation might be, built here: the repository has none yet. */
const SPARSE_SPANISH = {
    [INBOX]: { sections: { rooms: 'Salas' }, approvals: { 'see-all': 'Ver todas las aprobaciones' } },
    [SHELL]: { more: { workspace: 'Espacio de trabajo' } },
    [MODULE_NAMES]: { title: { approvals: 'Aprobaciones' } },
};

describe('a key a language lacks', () => {
    it('falls back to en-US’s words, never the key', () => {
        const t = translate('es-419', { ...BUNDLED, 'es-419': SPARSE_SPANISH as Record<string, Dictionary> });
        expect(say(t, SECTION_TITLES.rooms)).toBe('Salas');
        expect(say(t, SECTION_TITLES.notices)).toBe('Notices');
        expect(say(t, SEE_ALL)).toBe('Ver todas las aprobaciones');
        expect(say(t, inboxApprovals([approval('a'), approval('b')]).seeAllLabel)).toBe('See all approvals, 2 waiting');
        expect(say(t, WORKSPACE_LINE)).toBe('Espacio de trabajo');
        expect(say(t, ACCOUNT_LINE)).toBe('Account');
        expect(
            moreRows('admin')
                .map((row) => say(t, row.line))
                .slice(0, 2),
        ).toEqual(['Aprobaciones', 'Scheduled & activity']);
        expect(say(t, RECONNECTING_LINE)).toBe('Reconnecting…');
        expect(say(t, invitedLine(INVITES[1]!))).toBe('Ana invited you as an admin · 3 people in it');
        expect(say(t, PAGE_ROWS[0]!.accessibilityLabel)).toBe(
            'Roadmap, changed elsewhere, in Engineering, 3 versions of yours wait',
        );
    });
});

/** The screens that draw these view models (room-invite.tsx's rows only: its sheet is the Rooms wave's). */
const SCREENS = ['screens/attention.tsx', 'screens/more.tsx', 'screens/more-item.tsx', 'screens/shell-parts.tsx'];

const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

/** The invite rows' component, from its declaration to the end of the file. */
const inviteRowsCode = () => {
    const code = readFileSync(join(src, 'screens/room-invite.tsx'), 'utf8');
    return code.slice(code.indexOf('export function InviteRows'));
};

describe('the source', () => {
    it('keeps no English of its own: every label, hint and line is a key', () => {
        const offenders: string[] = [];
        const sources: [string, string][] = [
            ...SCREENS.map((file): [string, string] => [file, readFileSync(join(src, file), 'utf8')]),
            ['screens/room-invite.tsx (InviteRows)', inviteRowsCode()],
            [
                'screens/home.tsx (invites)',
                /<Section title=[^>]*testID="home-invites">/.exec(
                    readFileSync(join(src, 'screens/home.tsx'), 'utf8'),
                )![0],
            ],
        ];
        for (const [file, source] of sources) {
            const code = withoutComments(source);
            const patterns = [
                /\b(?:label|accessibilityLabel|accessibilityHint|hint|placeholder|title|headline|line|subtitle|error)="[^"]*[A-Za-z]{2}[^"]*"/g,
                /\b(?:label|title|text|headline|placeholder|accessibilityHint|accessibilityLabel): '[^']*[A-Za-z]{2}[^']*'/g,
                />\s*[A-Z][a-z][^<>{}();=]*</g,
                /`[A-Z][a-z]+ [^`]*\$\{/g,
                /\{'[^']*[A-Za-z]{2}[^']*'\}/g,
                /\? '[A-Z][a-z][^']*' :/g,
                /Alert\.alert\(\s*'/g,
            ];
            for (const pattern of patterns) {
                for (const match of code.matchAll(pattern)) {
                    offenders.push(`${file}: ${match[0].trim()}`);
                }
            }
        }
        expect(offenders).toEqual([]);
    });

    it('keeps no English in the view models’ lines: the Inbox’s, More’s and the banners’', () => {
        for (const file of ['shell/inbox.ts', 'shell/more.ts', 'shell/status-banners.ts']) {
            const code = withoutComments(readFileSync(join(src, file), 'utf8'));
            expect(code.match(/'[A-Z][a-z]+ [a-z][^']*'/g) ?? [], file).toEqual([]);
            expect(code.match(/`[^`]*[A-Za-z]{2} [^`]*\$\{[^`]*`/g) ?? [], file).toEqual([]);
        }
    });

    it('names only keys en-US has', () => {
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
        const all: Record<string, Map<string, string>> = {
            [INBOX]: leaves(read('en-US', INBOX)),
            [SHELL]: leaves(read('en-US', SHELL)),
            [SETTINGS]: leaves(read('en-US', SETTINGS)),
        };
        const named: Record<string, Set<string>> = { [INBOX]: new Set(), [SHELL]: new Set(), [SETTINGS]: new Set() };
        for (const file of files) {
            const code = readFileSync(file, 'utf8');
            const imports = /import \{([^}]*)\} from '\.\.\/i18n\/words'/.exec(code)?.[1] ?? '';
            for (const part of imports.split(',').map((name) => name.trim())) {
                const alias = /^(inbox|shell|settings)(?: as (\w+))?$/.exec(part);
                if (alias === null) {
                    continue;
                }
                const ns = alias[1] === 'inbox' ? INBOX : alias[1] === 'shell' ? SHELL : SETTINGS;
                for (const match of code.matchAll(new RegExp(`\\b${alias[2] ?? alias[1]}\\(\\s*'([^']+)'`, 'g'))) {
                    named[ns]!.add(match[1]!);
                }
            }
        }
        expect(named[INBOX]!.size).toBeGreaterThan(15);
        const missing = Object.entries(named).flatMap(([ns, keys]) => {
            const english = all[ns]!;
            return [...keys]
                .filter((key) => !english.has(key) && ![...english.keys()].some((leaf) => leaf.startsWith(`${key}_`)))
                .map((key) => `${ns}:${key}`);
        });
        expect(missing).toEqual([]);
        // Every `app.inbox` key is named by the app.
        const unused = [...ENGLISH[INBOX]!.keys()]
            .map((leaf) => leaf.replace(/_(admin|versions)?_?(one|other)?$/, '').replace(/_$/, ''))
            .filter((key) => !named[INBOX]!.has(key));
        expect([...new Set(unused)]).toEqual([]);
        expect(inbox('sections.rooms').key).toBe('app.inbox:sections.rooms');
    });
});
