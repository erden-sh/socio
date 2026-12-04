import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createElement as h } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';

import { I18nextProvider } from '@socio/i18n/react';

import { createAppI18n } from '../../src/i18n/instance';
import { say, type Translate, type Words } from '../../src/i18n/words';
import { tabLabelOptions, TabWords, type TabWordsAction } from '../../src/navigation/tab-words';
import { TAB_NAMES, TAB_WORDS_PARAM } from '../../src/navigation/tabs';

// The tab bar's words, rendered (PR #172's review): the native tabs read their options only as the
// navigator renders, so `TabWords` puts the labels said now on every tab's route's params whenever
// they change. A language change changes them, and so does a server's dictionary coming in after it,
// which leaves the language as it was: both must reach the tabs.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NAVIGATOR = 'tabs-1';

const route = (name: string, params?: object) => ({ key: `${name}-key`, name, ...(params ? { params } : {}) });

let renderer: ReactTestRenderer | null = null;

afterEach(() => {
    act(() => renderer?.unmount());
    renderer = null;
});

/** Renders `TabWords` as the tabs' layout does, with the routes' params as `dispatch` sets them. */
function mount(locale: string) {
    const app = createAppI18n(locale);
    const sent: TabWordsAction[] = [];
    let routes = TAB_NAMES.map((name) => route(name));
    const tree = () => h(I18nextProvider, { i18n: app.i18n }, h(TabWords, { navigator: NAVIGATOR, routes, dispatch }));
    const dispatch = (action: TabWordsAction) => {
        sent.push(action);
        // SET_PARAMS merges into the route's params, then the navigator renders its layout again.
        routes = routes.map((item) =>
            item.key === action.source ? { ...item, params: { ...item.params, ...action.payload.params } } : item,
        );
    };
    act(() => {
        renderer = create(tree());
    });
    const settle = () => {
        act(() => renderer!.update(tree()));
    };
    settle();
    const words = () => routes.map((item) => (item.params as Record<string, string> | undefined)?.[TAB_WORDS_PARAM]);
    return { app, sent, settle, words };
}

describe('the tabs’ words', () => {
    it('puts the labels on every tab once, then nothing while they stay', () => {
        const { sent, settle, words } = mount('en-US');
        expect(sent).toHaveLength(TAB_NAMES.length);
        expect(sent.every((action) => action.type === 'SET_PARAMS' && action.target === NAVIGATOR)).toBe(true);
        expect(new Set(words())).toEqual(new Set(['Home\nChats\nSpaces\nMore\nSearch']));
        settle();
        expect(sent).toHaveLength(TAB_NAMES.length);
    });

    it('follows a language change', () => {
        const { app, sent, settle, words } = mount('en-US');
        act(() => app.setLanguage('en-XA'));
        settle();
        expect(sent).toHaveLength(TAB_NAMES.length * 2);
        expect(words()[0]).not.toContain('Home');
        expect(
            words()[0]!
                .split('\n')
                .every((label) => label.startsWith('[')),
        ).toBe(true);
    });

    it('follows a server’s dictionary that comes in after the language, the language unchanged', () => {
        const { app, sent, settle, words } = mount('es-419');
        // No Spanish bundled yet: the tabs say en-US's words.
        expect(words()[0]).toBe('Home\nChats\nSpaces\nMore\nSearch');
        act(() =>
            app.setServerWords('es-419', 'app.shell', {
                tabs: { home: 'Inicio', chats: 'Chats', spaces: 'Espacios', more: 'Más', search: 'Buscar' },
            }),
        );
        settle();
        expect(app.i18n.language).toBe('es-419');
        expect(sent).toHaveLength(TAB_NAMES.length * 2);
        expect(new Set(words())).toEqual(new Set(['Inicio\nChats\nEspacios\nMás\nBuscar']));
        // The server's copy withdrawn: back to the bundled words.
        act(() => app.resetServerWords());
        settle();
        expect(words()[0]).toBe('Home\nChats\nSpaces\nMore\nSearch');
    });

    it('leaves routes that aren’t tabs alone', () => {
        const app = createAppI18n('en-US');
        const sent: TabWordsAction[] = [];
        act(() => {
            renderer = create(
                h(
                    I18nextProvider,
                    { i18n: app.i18n },
                    h(TabWords, {
                        navigator: NAVIGATOR,
                        routes: [route('Home'), route('Inbox')],
                        dispatch: (action: TabWordsAction) => sent.push(action),
                    }),
                ),
            );
        });
        expect(sent.map((action) => action.source)).toEqual(['Home-key']);
    });
});

describe('a tab’s label in its options', () => {
    it('is the title and the tab bar’s label, so iOS’s Search system item says the app’s words too', () => {
        const { i18n } = createAppI18n('en-XA');
        const t: Translate = (key, options) => i18n.t(key, options as never) as unknown as string;
        const pseudo = (line: Words) => say(t, line);
        for (const name of TAB_NAMES) {
            const options = tabLabelOptions(name, pseudo);
            expect(options.title, name).toMatch(/^\[/);
            expect(options.tabBarLabel, name).toBe(options.title);
        }
        expect(tabLabelOptions('Search', (line) => say(t, line)).tabBarLabel).not.toBe('Search');
        const shell = readFileSync(join(import.meta.dirname, '../../src/navigation/shell-tabs.tsx'), 'utf8');
        expect(shell).toContain('...tabLabelOptions(name, sayNow),');
    });
});
