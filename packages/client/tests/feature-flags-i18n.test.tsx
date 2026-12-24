// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { toast } from 'sonner';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { pseudoDictionary } from '@socio/i18n/pseudo';
import { FLAGS, type FlagAdminView, type FlagsAdminState } from '@socio/shared/flags';
import { setActiveLocale } from '@socio/shared/locale';
import type { WorkspaceState } from '@socio/shared/types';

import { FeaturesSection } from '../src/modules/settings/FeaturesSection';
import { ShellContext, type Shell } from '../src/shell/shell-context';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

// Settings → Optional features, Early access and In development name each
// flag in the reader's language (socio-138): settings.features:flags.<key>
// .title and .description, with the server's English for a flag this build
// has no words for, in the cards, the search and the save toasts.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const i18n = getI18n();
const dir = join(import.meta.dirname, '../../i18n');
const read = (path: string) => JSON.parse(readFileSync(join(dir, path), 'utf8')) as Record<string, unknown>;
const english = read('locales/en-US/settings.features.json') as Dictionary & {
    flags: Record<string, { title: string; description: string }>;
};
const notes = read('notes/settings.features.json');

let root: Root;
let host: HTMLDivElement;
let answer: FlagsAdminState;
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    vi.mocked(toast.success).mockClear();
    vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init?: RequestInit) =>
            Response.json((init?.method ?? 'GET') === 'GET' ? answer : { ok: true }),
        ),
    );
});
afterEach(async () => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    setActiveLocale('en-US');
    await i18n.changeLanguage('en-US');
});

const shell = { workspace: { user: { id: 'carol', name: 'Carol', role: 'admin' } }, refresh: vi.fn(async () => {}) };
const view = (over: Partial<FlagAdminView>): FlagAdminView => ({
    key: 'web-reads',
    title: 'Server title',
    description: 'Server description.',
    stage: 'ga',
    default: true,
    owner: 'server',
    removeBy: '2027-06-30',
    tools: [],
    you: { enabled: true, source: 'default' },
    everyone: { enabled: true, source: 'default' },
    workspaceBlocked: null,
    ...over,
});
const stateOf = (flags: FlagAdminView[]): FlagsAdminState => ({
    tenantId: 'main',
    flags,
    tiers: [],
    tierId: null,
    people: [],
    audit: [],
});
const show = async (flags: FlagAdminView[]) => {
    answer = stateOf(flags);
    await act(async () =>
        root.render(
            <MemoryRouter>
                <ShellContext.Provider value={shell as unknown as Shell & { workspace: WorkspaceState }}>
                    <FeaturesSection page="features" />
                </ShellContext.Provider>
            </MemoryRouter>,
        ),
    );
    await act(async () => {});
};
const card = (key: string) => host.querySelector(`[data-slot=flag][data-key="${key}"]`)!;
const saveOn = (key: string) =>
    // The card's one button is the workspace rule's Save.
    act(async () => card(key).querySelector('button')!.click());

it('has en-US words and translator notes for every flag, the same as flags.ts says', () => {
    expect(Object.keys(english.flags).sort()).toEqual(FLAGS.map((flag) => flag.key).sort());
    for (const flag of FLAGS) {
        expect(english.flags[flag.key], flag.key).toEqual({ title: flag.title, description: flag.description });
        for (const part of ['title', 'description']) {
            expect(notes[`flags.${flag.key}.${part}`], `${flag.key}.${part}`).toEqual(expect.any(String));
        }
    }
});

it('names a flag in en-US as flags.ts does, and a flag this build lacks by the server’s English', async () => {
    const known = FLAGS.find((flag) => flag.key === 'web-reads')!;
    await show([view({}), view({ key: 'newer-flag' })]);
    expect(card('web-reads').querySelector('h4')?.textContent).toBe(known.title);
    expect(card('web-reads').textContent).toContain(known.description);
    expect(card('newer-flag').querySelector('h4')?.textContent).toBe('Server title');
    expect(card('newer-flag').textContent).toContain('Server description.');
    // No workspace rule: Save clears it, and the toast names the flag.
    await saveOn('web-reads');
    expect(toast.success).toHaveBeenLastCalledWith(`${known.title}: the workspace rule is cleared`);
});

it('names flags in en-XA in the cards, the search and the save toast', async () => {
    const pseudo = pseudoDictionary(english);
    const flags = pseudo.flags as Record<string, { title: string; description: string }>;
    i18n.addResourceBundle('en-XA', 'settings.features', pseudo, true, true);
    setActiveLocale('en-XA');
    await i18n.changeLanguage('en-XA');
    // Enough flags for the search box.
    const keys = FLAGS.map((flag) => flag.key);
    // Dashboards has a workspace rule, so its Save saves it.
    const rule = { enabled: true, roles: [], people: [], updatedBy: 'carol', updatedAt: 1 };
    await show(keys.map((key) => view({ key, ...(key === 'dashboards' ? { workspace: rule } : {}) })));
    for (const key of keys) {
        expect(flags[key]!.title).not.toBe(english.flags[key]!.title);
        expect(card(key).querySelector('h4')?.textContent).toBe(flags[key]!.title);
        expect(card(key).textContent).toContain(flags[key]!.description);
        expect(card(key).textContent).not.toContain('Server');
    }
    await saveOn('dashboards');
    const saved = vi.mocked(toast.success).mock.calls.at(-1)![0] as string;
    expect(saved).toBe(i18n.t('settings.features:flag.saved', { flag: flags.dashboards!.title }));
    expect(saved).toContain(flags.dashboards!.title);
    expect(saved).not.toContain('Dashboards');
    // The search reads the words the page shows: a translated title's word
    // and a translated description's word each find their one flag, and the
    // English words, which the page no longer shows, find none.
    const search = host.querySelector<HTMLInputElement>('[data-slot=features-search]')!;
    const type = (value: string) =>
        act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value);
            search.dispatchEvent(new Event('input', { bubbles: true }));
        });
    const shown = () => [...host.querySelectorAll('[data-slot=flag]')].map((c) => c.getAttribute('data-key'));
    // The pseudo-locale keeps the words apart, so the n-th English word is the n-th word.
    const wordOf = (english: string, pseudo: string, word: string) => {
        const at = english.split(/\s+/).indexOf(word);
        expect(at, word).toBeGreaterThanOrEqual(0);
        return pseudo.split(/\s+/)[at]!.replace(/^\[/, '');
    };
    await type(wordOf(english.flags['dataset-views']!.title, flags['dataset-views']!.title, 'views'));
    expect(shown()).toEqual(['dataset-views']);
    await type(wordOf(english.flags.dashboards!.description, flags.dashboards!.description, 'tiles,'));
    expect(shown()).toEqual(['dashboards']);
    await type('tiles');
    expect(host.querySelector('[data-slot=features-no-match]')).not.toBeNull();
});

it('takes a flag’s words a locale lacks from en-US, never a key', async () => {
    // A test fixture, not a translation: es-419 with a title and no description.
    i18n.addResourceBundle(
        'es-419',
        'settings.features',
        { flags: { 'web-reads': { title: 'FIXTURE es-419 title' } } },
        true,
        true,
    );
    setActiveLocale('es-419');
    await i18n.changeLanguage('es-419');
    await show([view({})]);
    expect(card('web-reads').querySelector('h4')?.textContent).toBe('FIXTURE es-419 title');
    expect(card('web-reads').textContent).toContain(english.flags['web-reads']!.description);
    expect(card('web-reads').textContent).not.toContain('flags.');
    i18n.removeResourceBundle('es-419', 'settings.features');
});
