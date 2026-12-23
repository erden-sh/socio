// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { getI18n } from 'react-i18next';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createI18n } from '@socio/i18n';
import type { Dictionary } from '@socio/i18n/keys';
import { pseudoDictionary } from '@socio/i18n/pseudo';
import { setActiveLocale } from '@socio/shared/locale';
import type { PageTitle } from '@socio/shared/pages/page-library';
import { freshnessLabel, freshnessWhen, type PageSearchResult } from '@socio/shared/pages/page-search';
import type { Space, WorkspaceState } from '@socio/shared/types';

import { spacesModule } from '../src/modules/spaces/module';
import type { ModuleContext } from '../src/modules/types';

// A page's freshness line ("Edited 3 days ago", "Used this week") is said
// through spaces.nav:fresh.*, from shared's freshnessWhen: in en-US the
// very words shared's freshnessLabel (the models' tools) says, and in
// en-XA (the pseudo-locale) translated, in the palette's page entries,
// listed and found by text. The Space library's line says the same keys
// (library-search-ui.test.tsx reads its en-US words).

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 8, 12);
const locales = join(import.meta.dirname, '../../i18n/locales/en-US');
const pseudo = (ns: string) =>
    pseudoDictionary(JSON.parse(readFileSync(join(locales, `${ns}.json`), 'utf8')) as Dictionary);

const space = { id: 's1', name: 'Delta', description: '', createdAt: 1, access: 'editor' } as unknown as Space;
const workspace = { user: { id: 'u-ada', name: 'Ada', role: 'admin' }, spaces: [space] } as unknown as WorkspaceState;
const titles = [
    { id: 'p1', spaceId: 's1', title: 'Roadmap', freshness: { basis: 'edited', at: NOW - 3 * DAY } },
] as unknown as PageTitle[];
const hits = {
    results: [{ ...titles[0]!, snippet: [], freshness: { basis: 'used', at: NOW - 2 * DAY } }],
} as unknown as PageSearchResult;

const i18n = getI18n();
const say = (freshness: Parameters<typeof freshnessWhen>[0]) => {
    const { basis, range, when } = freshnessWhen(freshness, NOW);
    return i18n.t(`spaces.nav:fresh.${basis}`, { context: range, when });
};

beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string) => {
            const path = new URL(String(input), 'http://app.test').pathname;
            return Response.json(path === '/api/pages/titles' ? titles : path === '/api/spaces/search' ? hits : {});
        }),
    );
});
afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setActiveLocale('en-US');
    await i18n.changeLanguage('en-US');
});

it('says in en-US the very words freshnessLabel says', () => {
    for (const days of [0, 1, 2, 3, 6, 7, 13, 14, 20, 30, 31, 45, 60, 61, 90, 200, 364, 365, 800, 1200]) {
        for (const basis of ['edited', 'used'] as const) {
            const freshness = { basis, at: NOW - days * DAY };
            expect(say(freshness), `${basis} ${days}`).toBe(freshnessLabel(freshness, NOW));
        }
    }
    // A clock ahead of the server's still reads as today.
    expect(say({ basis: 'edited', at: NOW + DAY })).toBe('Edited today');
});

it('says the palette entries’ freshness in en-XA, listed and found by text', async () => {
    i18n.addResourceBundle('en-XA', 'spaces.nav', pseudo('spaces.nav'), true, true);
    i18n.addResourceBundle('en-XA', 'modules.details', pseudo('modules.details'), true, true);
    setActiveLocale('en-XA');
    await i18n.changeLanguage('en-XA');
    const edited = say({ basis: 'edited', at: NOW - 3 * DAY });
    const used = say({ basis: 'used', at: NOW - 2 * DAY });
    expect(edited).not.toBe('Edited 3 days ago');
    expect(used).not.toBe('Used this week');
    const context = { t: i18n.t.bind(i18n), workspace } as unknown as ModuleContext;
    const signal = new AbortController().signal;
    const listed = await spacesModule.loadCommands!(context, signal);
    expect(listed.map((command) => command.note)).toEqual([edited]);
    const found = await spacesModule.search!.run(context, 'roadmap', { exact: false }, signal);
    expect(found.commands.map((command) => command.note)).toEqual([used]);
});

it('says the English line, never a key, under a t whose spaces.nav lacks the freshness words', async () => {
    const english = (ns: string) => JSON.parse(readFileSync(join(locales, `${ns}.json`), 'utf8')) as Dictionary;
    const { fresh: _fresh, ...withoutFresh } = english('spaces.nav');
    const bare = createI18n({
        locale: 'en-US',
        resources: {
            'en-US': {
                modules: english('modules'),
                'modules.details': english('modules.details'),
                // An older copy of the namespace, from before the fresh.* keys.
                'spaces.nav': withoutFresh,
            },
        },
        namespaces: ['modules', 'modules.details', 'spaces.nav'],
    });
    const context = { t: bare.getFixedT('en-US'), workspace } as unknown as ModuleContext;
    const listed = await spacesModule.loadCommands!(context, new AbortController().signal);
    expect(listed.map((command) => command.note)).toEqual(['Edited 3 days ago']);
});
