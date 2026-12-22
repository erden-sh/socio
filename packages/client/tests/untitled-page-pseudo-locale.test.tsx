// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { pseudoDictionary } from '@socio/i18n/pseudo';
import { setActiveLocale } from '@socio/shared/locale';
import type { Page, PageTitle } from '@socio/shared/pages/page-library';
import type { PageSearchResult } from '@socio/shared/pages/page-search';
import type { Space, WorkspaceState } from '@socio/shared/types';

import { spacesModule } from '../src/modules/spaces/module';
import { PromoteFindingDialog } from '../src/modules/spaces/PromoteFindingDialog';
import type { ModuleContext } from '../src/modules/types';

// A page with no title, named in en-XA (the pseudo-locale) wherever the web
// client names it: the follow-up dialog's title and citation, and the ⌘K
// palette's page entries, listed and found by text. Never "Untitled page".

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const locales = join(import.meta.dirname, '../../i18n/locales/en-US');
const read = (ns: string) => JSON.parse(readFileSync(join(locales, `${ns}.json`), 'utf8')) as Dictionary;
const pseudo = (ns: string) => pseudoDictionary(read(ns));
const NAMESPACES = ['spaces.promote', 'spaces.nav', 'modules.details'];
const ENGLISH = 'Untitled page';

const space = { id: 's1', name: 'Delta', description: '', createdAt: 1, access: 'editor' } as unknown as Space;
const page = {
    id: 'p1',
    spaceId: 's1',
    title: '  ',
    content: 'Sigma tau.',
} as unknown as Page;
const workspace = {
    user: { id: 'u-ada', name: 'Ada', role: 'admin' },
    spaces: [space],
    dots: [],
    setup: { model: true, voice: false, telegram: 'not_configured', missing: [] },
    permissions: { createSpaces: true },
} as unknown as WorkspaceState;
const titles: PageTitle[] = [
    { id: 'p1', spaceId: 's1', title: '', freshness: { basis: 'edited', at: Date.now() } } as unknown as PageTitle,
];
const hits: PageSearchResult = {
    results: [{ ...titles[0]!, snippet: 'Sigma' }],
} as unknown as PageSearchResult;

let host: HTMLDivElement;
let root: Root;
const i18n = getI18n();
beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    for (const ns of NAMESPACES) {
        i18n.addResourceBundle('en-XA', ns, pseudo(ns), true, true);
    }
    setActiveLocale('en-XA');
    await i18n.changeLanguage('en-XA');
    vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string) => {
            const path = new URL(String(input), 'http://app.test').pathname;
            const body = path === '/api/pages/titles' ? titles : path === '/api/spaces/search' ? hits : {};
            return Response.json(body);
        }),
    );
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(async () => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    setActiveLocale('en-US');
    await i18n.changeLanguage('en-US');
});

it('names an untitled page in en-XA in the follow-up dialog’s title and citation', async () => {
    const untitled = pseudo('spaces.promote')['untitled'] as string;
    expect(untitled).not.toBe(ENGLISH);
    await act(async () =>
        root.render(
            <MemoryRouter>
                <PromoteFindingDialog page={page} workspace={workspace} onClose={() => {}} onAskGoal={() => {}} />
            </MemoryRouter>,
        ),
    );
    const form = document.querySelector('[data-slot="promote-finding-form"]');
    expect(form).not.toBeNull();
    const title = form!.querySelector('input')!;
    const body = form!.querySelector('textarea')!;
    expect(title.value).toBe(untitled);
    expect(body.value).toContain(`[${untitled}](/spaces/s1/pages/p1)`);
    expect(`${title.value}\n${body.value}`).not.toContain(ENGLISH);
});

it('names an untitled page in en-XA in the palette, listed and found by its text', async () => {
    const untitled = pseudo('spaces.nav')['untitled-page'] as string;
    expect(untitled).not.toBe(ENGLISH);
    const context = { t: i18n.t.bind(i18n), workspace } as unknown as ModuleContext;
    const signal = new AbortController().signal;
    const listed = await spacesModule.loadCommands!(context, signal);
    expect(listed.map((command) => command.label)).toEqual([untitled]);
    const found = await spacesModule.search!.run(context, 'sigma', { exact: false }, signal);
    expect(found.commands.map((command) => command.label)).toEqual([untitled]);
});
