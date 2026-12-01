// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { I18nextProvider } from '@socio/i18n/react';
import ROUTES from '@socio/i18n/route-namespaces.json';
import type { PageI18n } from '@socio/shared/web/web';

import { RETRY_AFTER_MS, RETRY_DELAY_MS } from '../src/i18n/on-demand';
import { applyLocale, I18N_CREDENTIALS, pageInstance } from '../src/i18n/page-instance';

import { OnboardingFixture } from './fixtures/onboarding-app';
import { rawKeysIn } from './setup/raw-keys';

// The getting-started offer on Home, in a real page instance: the page
// inlines the root's namespaces, not `onboarding`, which the offer loads
// on demand. Until it's in, and if it never comes (an auth proxy in front
// of Socio redirecting the file to its sign-in page, a 404, the network),
// the offer shows nothing, never "offer.title"; once it's in, its words.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const EN_US = join(import.meta.dirname, '../../i18n/locales/en-US');
const dictionary = (ns: string) => JSON.parse(readFileSync(join(EN_US, `${ns}.json`), 'utf8')) as object;
const ROOT_NAMESPACES = (ROUTES as unknown as Record<string, string[]>).root!;

const page: PageI18n = {
    locale: 'en-US',
    dir: 'ltr',
    manifest: {
        release: '1.0.0',
        locales: {
            'en-US': { coverage: 1, ns: { onboarding: { hash: 'h1', sourceHash: 'h1' } } },
            'es-US': { coverage: 1, ns: { onboarding: { hash: 'h2', sourceHash: 'h2' } } },
        },
    },
    resources: { 'en-US': Object.fromEntries(ROOT_NAMESPACES.map((ns) => [ns, dictionary(ns)])) },
    offered: ['en-US'],
};

let root: Root, host: HTMLElement, requests: Array<{ url: string; init?: RequestInit }>;
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    requests = [];
    window.matchMedia = (query: string) =>
        ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

/** Serves `/i18n/...` with `serve`, and records every request. */
function stubFetch(serve: (url: string) => Promise<Response>) {
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init?: RequestInit) => {
            requests.push({ url: String(url), init });
            return serve(String(url));
        }),
    );
}

/**
 * A page instance of its own (i18next keeps the page's resources object as
 * its store, so each gets a copy) that doesn't wait between the backend's
 * own retries after a network error.
 */
function instance(): I18n {
    const i18n = pageInstance(structuredClone(page));
    (i18n.services.backendConnector as unknown as { maxRetries: number }).maxRetries = 0;
    return i18n;
}

async function settle(i18n: I18n) {
    await act(async () => {
        for (let tick = 0; tick < 10; tick++) {
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
    });
    void i18n;
}

const offer = () => host.querySelector('[data-tour="onboarding-offer"]');

function renderOffer(i18n: I18n) {
    act(() =>
        root.render(
            <I18nextProvider i18n={i18n}>
                <OnboardingFixture />
            </I18nextProvider>,
        ),
    );
}

it('shows the offer in en-US once `onboarding` has loaded, and nothing before', async () => {
    let serve!: () => void;
    const served = new Promise<void>((resolve) => (serve = resolve));
    stubFetch(async (url) => {
        await served;
        expect(url).toBe('/i18n/en-US/onboarding.h1.json');
        return Response.json(dictionary('onboarding'));
    });
    const i18n = instance();
    renderOffer(i18n);
    await settle(i18n);
    // Not inlined, still loading: nothing, not keys.
    expect(offer()).toBeNull();
    expect(rawKeysIn(host)).toEqual([]);
    serve();
    await settle(i18n);
    expect(offer()?.textContent).toContain('Find your way around Socio');
    expect(rawKeysIn(host)).toEqual([]);
    expect(host.textContent).not.toMatch(/offer\.(title|description|start|skip|later)/);
});

const failures: [string, () => Promise<Response>][] = [
    // A proxy's sign-in redirect to another origin: `mode: 'same-origin'` makes it a network error.
    ['an auth proxy’s redirect', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a 404', async () => new Response('Not found', { status: 404 })],
    ['a sign-in page instead of JSON', async () => new Response('<!doctype html><title>Sign in</title>')],
];
for (const [name, serve] of failures) {
    it(`never shows keys when \`onboarding\` fails to load (${name}), and retries`, async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
        let ok = false;
        stubFetch(() => (ok ? Promise.resolve(Response.json(dictionary('onboarding'))) : serve()));
        const i18n = instance();
        renderOffer(i18n);
        await settle(i18n);
        expect(requests.map((r) => r.url)).toContain('/i18n/en-US/onboarding.h1.json');
        // i18next calls a namespace whose load failed "ready": the offer must still show nothing.
        expect(i18n.hasLoadedNamespace('onboarding')).toBe(true);
        expect(offer()).toBeNull();
        expect(rawKeysIn(host)).toEqual([]);
        expect(host.textContent).not.toMatch(/offer\./);

        // One retry, a little later: it fails again, still nothing.
        const before = requests.length;
        await act(async () => vi.advanceTimersByTime(RETRY_DELAY_MS + 10));
        await settle(i18n);
        expect(requests.length).toBe(before + 1);
        expect(offer()).toBeNull();
        expect(rawKeysIn(host)).toEqual([]);

        // The next page, a while later, tries again, and this time the file comes.
        ok = true;
        await act(async () => vi.advanceTimersByTime(RETRY_AFTER_MS + 10));
        act(() => root.render(<I18nextProvider i18n={i18n}>{null}</I18nextProvider>));
        renderOffer(i18n);
        await settle(i18n);
        expect(offer()?.textContent).toContain('Find your way around Socio');
        expect(rawKeysIn(host)).toEqual([]);
    });
}

it('falls back to en-US where a locale’s file fails and en-US is in', async () => {
    stubFetch(async (url) =>
        url.includes('/en-US/')
            ? Response.json(dictionary('onboarding'))
            : Promise.reject(new TypeError('Failed to fetch')),
    );
    const i18n = instance();
    await act(async () => {
        await i18n.loadNamespaces(['onboarding']);
    });
    await act(async () => {
        await applyLocale(i18n, 'es-US');
    });
    renderOffer(i18n);
    await settle(i18n);
    expect(i18n.language).toBe('es-US');
    expect(offer()?.textContent).toContain('Find your way around Socio');
    expect(rawKeysIn(host)).toEqual([]);
});

it('fetches the dictionaries and the manifest with the page’s cookies (same origin)', async () => {
    expect(I18N_CREDENTIALS).toBe('same-origin');
    stubFetch(async (url) =>
        url.startsWith('/i18n/manifest.json')
            ? Response.json({
                  release: '1.0.0',
                  locales: { fr: { coverage: 1, ns: { onboarding: { hash: 'h3', sourceHash: 'h3' } } } },
              })
            : Response.json(dictionary('onboarding')),
    );
    const i18n = instance();
    await act(async () => {
        await i18n.loadNamespaces(['onboarding']);
        await applyLocale(i18n, 'fr');
    });
    const bundle = requests.find((r) => r.url === '/i18n/en-US/onboarding.h1.json');
    const manifest = requests.find((r) => r.url.startsWith('/i18n/manifest.json'));
    expect(bundle?.init).toMatchObject({ mode: 'same-origin', credentials: 'same-origin' });
    expect(manifest?.init).toMatchObject({ credentials: 'same-origin' });
});
