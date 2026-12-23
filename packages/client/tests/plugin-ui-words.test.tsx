// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n, setI18n } from 'react-i18next';
import { afterEach, beforeEach, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { pseudoDictionary } from '@socio/i18n/pseudo';
import { createReactI18n, I18nextProvider } from '@socio/i18n/react';
import {
    AgendaList,
    AvatarChoices,
    EditorShell,
    MiniMonth,
    MonthGrid,
    usePluginUiText,
    type CalendarEvent,
} from '@socio/plugin-ui';

import { App as PlannerApp } from '../src/plugins/planner/App';
import { plannerTime } from '../src/plugins/planner/dates';
import type { PlannerState } from '../src/plugins/planner/types';

// @socio/plugin-ui's calendar and editor say their own words through
// `plugin-ui`: in the workspace's language under its i18next instance, in
// the en-US source strings (the English they said before) in a plugin's
// frame, which has none, and a caller's label props still win.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const ENGLISH = JSON.parse(
    readFileSync(join(import.meta.dirname, '../../i18n/locales/en-US/plugin-ui.json'), 'utf8'),
) as Dictionary;

let root: Root | undefined;
let host: HTMLDivElement;

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
});

afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    host.remove();
    document.body.innerHTML = '';
});

function render(node: ReactNode) {
    act(() => {
        root = createRoot(host);
        root.render(node);
    });
    return document.body;
}

// A Wednesday in New York, the planner's zone.
const NOW = Date.UTC(2026, 10, 18, 17);
const TODAY = plannerTime.dayKey(NOW);
const YESTERDAY = plannerTime.dayKey(NOW - 86_400_000);
const event = (id: string, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
    id,
    title: `Post ${id}`,
    start: NOW,
    color: '#336699',
    ...extra,
});
const accounts = ['a', 'b', 'c', 'd', 'e'].map((id) => ({
    id,
    label: `Account ${id}`,
    color: '#336699',
    initial: id.toUpperCase(),
}));

function Words() {
    const t = usePluginUiText();
    return (
        <p data-testid="words">
            {[t('account.all'), t('account.extra', { extra: 2 }), t('account.extra', { extra: 1234 })].join('|')}
        </p>
    );
}

function Calendar() {
    const noop = () => {};
    return (
        <>
            <AgendaList
                keys={[YESTERDAY, TODAY]}
                todayKey={TODAY}
                events={[event('1', { allDay: true })]}
                variant="colored"
                time={plannerTime}
                onPointerDown={noop}
                onOpen={noop}
                onCreate={noop}
            />
            <MonthGrid
                anchor={NOW}
                keys={plannerTime.monthKeys(NOW)}
                todayKey={TODAY}
                events={['1', '2', '3', '4', '5'].map((id) => event(id))}
                variant="colored"
                time={plannerTime}
                onPointerDown={noop}
                onOpen={noop}
                onCreate={noop}
            />
            <MiniMonth anchor={NOW} today={TODAY} marked={new Set()} time={plannerTime} onPick={noop} />
            <AvatarChoices accounts={accounts} value="a" onChange={noop} />
            <Words />
            <EditorShell title="Draft" onClose={noop} editor={<p>Body</p>} />
        </>
    );
}

const said = (page: HTMLElement) => ({
    add: page.querySelector('[data-day] button')?.textContent,
    empty: page.querySelector('[data-day] p')?.textContent,
    allDay: page.querySelector('[data-post] .tabular-nums')?.textContent,
    // The month view's "N more" button.
    more: page.querySelector('button.px-1')?.textContent,
    previous: page.querySelectorAll('button[aria-label]')[0]?.getAttribute('aria-label'),
    next: page.querySelectorAll('button[aria-label]')[1]?.getAttribute('aria-label'),
    account: page.querySelector('[role="radiogroup"]')?.getAttribute('aria-label'),
    words: page.querySelector('[data-testid="words"]')?.textContent,
    preview: page.querySelector('aside h2')?.textContent,
});

it('says the en-US words it said before in a plugin frame, which has no i18next instance', () => {
    // The client's tests have a global en-US instance (setup/en-us-i18n.ts); a plugin's frame has none.
    const global = getI18n();
    setI18n(undefined as unknown as typeof global);
    let page: HTMLElement;
    try {
        page = render(<Calendar />);
    } finally {
        setI18n(global);
    }
    expect(said(page)).toEqual({
        add: 'Add',
        empty: 'Nothing scheduled',
        allDay: 'All day',
        more: '2 more',
        previous: 'Previous month',
        next: 'Next month',
        account: 'Account',
        words: 'All|+2|+1,234',
        preview: 'Preview',
    });
});

it("says the workspace's language under its instance (en-XA, the pseudo-locale)", () => {
    const i18n = createReactI18n({
        locale: 'en-XA',
        resources: { 'en-XA': { 'plugin-ui': pseudoDictionary(ENGLISH) } },
        namespaces: ['plugin-ui'],
    });
    const words = said(
        render(
            <I18nextProvider i18n={i18n}>
                <Calendar />
            </I18nextProvider>,
        ),
    );
    for (const [name, text] of Object.entries(words)) {
        expect(text, name).toBeTruthy();
        expect(text, name).not.toMatch(/^(agenda|month|account|editor)\./);
    }
    // Every word the English page said is now pseudo-localized.
    expect(words.add).not.toBe('Add');
    expect(words.empty).not.toBe('Nothing scheduled');
    expect(words.allDay).not.toBe('All day');
    expect(words.more).not.toBe('2 more');
    expect(words.previous).not.toBe('Previous month');
    expect(words.next).not.toBe('Next month');
    expect(words.account).not.toBe('Account');
    expect(words.words?.split('|')[0]).not.toBe('All');
    expect(words.preview).not.toBe('Preview');
});

it('falls back to en-US for a key the reader’s locale lacks, never a raw key', () => {
    // A test fixture, not a translation: es-419 has one key and lacks the rest.
    const i18n = createReactI18n({
        locale: 'es-419',
        resources: {
            'es-419': { 'plugin-ui': { editor: { preview: '[es-419 fixture]' } } },
            'en-US': { 'plugin-ui': ENGLISH },
        },
        namespaces: ['plugin-ui'],
    });
    const words = said(
        render(
            <I18nextProvider i18n={i18n}>
                <Calendar />
            </I18nextProvider>,
        ),
    );
    expect(words.preview).toBe('[es-419 fixture]');
    expect(words.add).toBe('Add');
    expect(words.allDay).toBe('All day');
    expect(words.account).toBe('Account');
});

it('says en-US for each key a partial or empty dictionary lacks, with no en-US behind it', () => {
    // Test fixtures, not translations: an instance holding only some of plugin-ui, or none of it.
    for (const words of [{ editor: { preview: '[es-419 fixture]' } }, {}]) {
        const i18n = createReactI18n({
            locale: 'es-419',
            resources: { 'es-419': { 'plugin-ui': words } },
            namespaces: ['plugin-ui'],
        });
        const said_ = said(
            render(
                <I18nextProvider i18n={i18n}>
                    <Calendar />
                </I18nextProvider>,
            ),
        );
        act(() => root?.unmount());
        root = undefined;
        expect(said_).toEqual({
            add: 'Add',
            empty: 'Nothing scheduled',
            allDay: 'All day',
            more: '2 more',
            previous: 'Previous month',
            next: 'Next month',
            account: 'Account',
            words: 'All|+2|+1,234',
            preview: 'editor' in words ? '[es-419 fixture]' : 'Preview',
        });
    }
});

it('says the en-US words under an instance without plugin-ui, such as a plugin page’s own', () => {
    // Inline resources and no backend: i18next calls it ready, yet it has none of these words.
    const i18n = createReactI18n({
        locale: 'en-US',
        resources: { 'en-US': { planner: { title: 'Planner' } } },
        namespaces: ['planner'],
    });
    const words = said(
        render(
            <I18nextProvider i18n={i18n}>
                <Calendar />
            </I18nextProvider>,
        ),
    );
    expect(words.add).toBe('Add');
    expect(words.preview).toBe('Preview');
    expect(words.words).toBe('All|+2|+1,234');
});

it("keeps a caller's own labels over the defaults", () => {
    const noop = () => {};
    const page = render(
        <>
            <AgendaList
                keys={[YESTERDAY, TODAY]}
                todayKey={TODAY}
                events={[]}
                variant="colored"
                time={plannerTime}
                addLabel="Add post"
                emptyLabel="No posts"
                onPointerDown={noop}
                onOpen={noop}
                onCreate={noop}
            />
            <AvatarChoices accounts={accounts} value="a" onChange={noop} label="Handle" />
        </>,
    );
    expect(said(page)).toMatchObject({ add: 'Add post', empty: 'No posts', account: 'Handle' });
});

it('says the planner page’s calendar words in en-US under its own instance, which has only planner', async () => {
    // As packages/client/src/plugins/planner/main.tsx makes it: inline, no backend, no plugin-ui.
    const planner = JSON.parse(
        readFileSync(join(import.meta.dirname, '../../i18n/locales/en-US/planner.json'), 'utf8'),
    ) as Dictionary;
    const i18n = createReactI18n({
        locale: 'en-US',
        resources: { 'en-US': { planner } },
        namespaces: ['planner'],
    });
    Element.prototype.scrollIntoView ??= () => {};
    const state: PlannerState = {
        now: NOW,
        voice: { notes: '' },
        posts: [
            {
                id: 'p1',
                status: 'draft',
                account: 'acme',
                plannedAt: NOW,
                topic: '',
                notes: '',
                parts: [{ text: 'Hello from Ada' }],
            },
        ],
        replies: [],
    };
    await act(async () => {
        root = createRoot(host);
        root.render(
            <I18nextProvider i18n={i18n}>
                <PlannerApp initial={state} />
            </I18nextProvider>,
        );
    });
    const labels = [...document.querySelectorAll('[aria-label]')].map((node) => node.getAttribute('aria-label'));
    expect(labels).toEqual(expect.arrayContaining(['Account', 'Previous month', 'Next month']));
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/\b(agenda|month|account|editor)\.[a-z-]+/);
    expect(labels.join(' ')).not.toMatch(/\b(agenda|month|account|editor)\.[a-z-]+/);
});

function Forms() {
    // Untyped, so a key plugin-ui lacks can be asked for.
    const t = usePluginUiText() as unknown as (...args: unknown[]) => string;
    return (
        <p data-testid="forms">
            {[
                t('account.all'),
                t('account.extra', { extra: 3 }),
                t('account.all', 'Ignored default'),
                t('account.missing', 'Own default'),
                t('account.extra', 'Ignored default', { extra: 4 }),
                t('account.missing', 'Own {{n}} default', { n: 5 }),
                t('account.missing', { defaultValue: 'Option default' }),
                t('account.missing', 'Argument {{n}}', { defaultValue: 'Options {{n}}', n: 6 }),
            ].join('|')}
        </p>
    );
}

const forms = (page: HTMLElement) => page.querySelector('[data-testid="forms"]')?.textContent;

it("accepts t()'s call forms, with and without a default value, in each setting", () => {
    // en-US under an instance, es-419 lacking every key but one (a test fixture, not a translation), and no instance.
    const english = 'All|+3|All|Own default|+4|Own 5 default|Option default|Options 6';
    const instances = [
        createReactI18n({
            locale: 'en-US',
            resources: { 'en-US': { 'plugin-ui': ENGLISH } },
            namespaces: ['plugin-ui'],
        }),
        createReactI18n({
            locale: 'es-419',
            resources: { 'es-419': { 'plugin-ui': { account: { all: '[es-419 fixture]' } } } },
            namespaces: ['plugin-ui'],
        }),
    ];
    const results = instances.map((i18n) => {
        const page = render(
            <I18nextProvider i18n={i18n}>
                <Forms />
            </I18nextProvider>,
        );
        const text = forms(page);
        act(() => root?.unmount());
        root = undefined;
        return text;
    });
    expect(results[0]).toBe(english);
    expect(results[1]).toBe(
        '[es-419 fixture]|+3|[es-419 fixture]|Own default|+4|Own 5 default|Option default|Options 6',
    );

    const global = getI18n();
    setI18n(undefined as unknown as typeof global);
    let page: HTMLElement;
    try {
        page = render(<Forms />);
    } finally {
        setI18n(global);
    }
    expect(forms(page)).toBe(english);
});
