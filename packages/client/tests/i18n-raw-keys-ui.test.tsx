// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { i18n as I18n } from 'i18next';
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { I18nextProvider, useTranslation } from '@socio/i18n/react';
import ROUTES from '@socio/i18n/route-namespaces.json';
import type { PageI18n } from '@socio/shared/web/web';

import { onDemand, retryFailedNamespaces, RETRY_AFTER_MS } from '../src/i18n/on-demand';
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
            // Sparse: its files may lack keys, which en-US's words must cover.
            'es-US': { coverage: 0.2, ns: { onboarding: { hash: 'h2', sourceHash: 'h2' } } },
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

        // The next page, too soon: no new request, still nothing.
        const before = requests.length;
        act(() => retryFailedNamespaces(i18n));
        await settle(i18n);
        expect(requests.length).toBe(before);
        expect(offer()).toBeNull();

        // A page a while later tries again: it fails again, still nothing.
        await act(async () => vi.advanceTimersByTime(RETRY_AFTER_MS + 10));
        act(() => retryFailedNamespaces(i18n));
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

// The retries are the instance's, not a component's: nothing a component
// leaves behind (it unmounted, or StrictMode ran its effects twice) stops
// the next page from trying again for the ones still waiting.
const Title = onDemand(['onboarding'], function Title({ slot }: { slot: string }) {
    const { t } = useTranslation(['onboarding']);
    return <p data-slot={slot}>{t('onboarding:offer.title')}</p>;
});

function failingThenServing() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
    const state = { ok: false };
    stubFetch(() =>
        state.ok
            ? Promise.resolve(Response.json(dictionary('onboarding')))
            : Promise.reject(new TypeError('Failed to fetch')),
    );
    return state;
}

/** The next page, RETRY_AFTER_MS on, with the file served: one request, and the words show. */
async function nextPage(i18n: I18n, state: { ok: boolean }) {
    state.ok = true;
    const before = requests.length;
    await act(async () => vi.advanceTimersByTime(RETRY_AFTER_MS + 10));
    act(() => retryFailedNamespaces(i18n));
    await settle(i18n);
    expect(requests.length).toBe(before + 1);
}

it('tries again on the next page after the component that met the failure went away', async () => {
    const state = failingThenServing();
    const i18n = instance();
    const render = (both: boolean) =>
        act(() =>
            root.render(
                <I18nextProvider i18n={i18n}>
                    {both && <Title key="first" slot="first" />}
                    <Title key="second" slot="second" />
                </I18nextProvider>,
            ),
        );
    render(true);
    await settle(i18n);
    expect(host.querySelector('[data-slot]')).toBeNull();
    render(false);
    await nextPage(i18n, state);
    expect(host.querySelector('[data-slot="second"]')?.textContent).toBe('Find your way around Socio');
    expect(rawKeysIn(host)).toEqual([]);
});

it('tries again on the next page under StrictMode, mounting after the load already failed', async () => {
    const state = failingThenServing();
    const i18n = instance();
    // A route's clientLoader asked for it, and the load failed, before anything that shows it mounted.
    await act(async () => {
        await i18n.loadNamespaces(['onboarding']);
    });
    // StrictMode runs the effect, its cleanup, and the effect again.
    act(() =>
        root.render(
            <I18nextProvider i18n={i18n}>
                <StrictMode>
                    <Title slot="strict" />
                </StrictMode>
            </I18nextProvider>,
        ),
    );
    await settle(i18n);
    expect(host.querySelector('[data-slot]')).toBeNull();
    await nextPage(i18n, state);
    expect(host.querySelector('[data-slot="strict"]')?.textContent).toBe('Find your way around Socio');
    expect(rawKeysIn(host)).toEqual([]);
});

it('tries again on the next page after a load that failed with nothing mounted to see it', async () => {
    const state = failingThenServing();
    let fail!: () => void;
    const failing = new Promise<void>((resolve) => (fail = resolve));
    const fetchNow = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (!state.ok) {
            await failing;
        }
        return fetchNow(url, init);
    });
    const i18n = instance();
    const show = (shown: boolean) =>
        act(() => root.render(<I18nextProvider i18n={i18n}>{shown && <Title slot="late" />}</I18nextProvider>));
    show(true);
    await settle(i18n);
    // Away before the file answers; then it fails.
    show(false);
    fail();
    await settle(i18n);
    await nextPage(i18n, state);
    show(true);
    await settle(i18n);
    expect(host.querySelector('[data-slot="late"]')?.textContent).toBe('Find your way around Socio');
    expect(rawKeysIn(host)).toEqual([]);
});

// A sparse locale's file (es-US at 20%) has some of a namespace's words;
// without en-US's behind it, the rest would show as keys.
const SPARSE = { offer: { label: 'Primeros pasos' } };
const enUsStates: [string, () => Promise<Response>][] = [
    ['failed', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['answered empty', async () => Response.json({})],
    ['still loading', () => new Promise<Response>(() => {})],
];
for (const [name, enUs] of enUsStates) {
    it(`shows nothing where a locale’s file is sparse and en-US’s ${name}, never the missing keys`, async () => {
        stubFetch((url) => (url.includes('/es-US/') ? Promise.resolve(Response.json(SPARSE)) : enUs()));
        const i18n = pageInstance(structuredClone({ ...page, locale: 'es-US' }));
        (i18n.services.backendConnector as unknown as { maxRetries: number }).maxRetries = 0;
        act(() =>
            root.render(
                <I18nextProvider i18n={i18n}>
                    <Title slot="sparse" />
                </I18nextProvider>,
            ),
        );
        await settle(i18n);
        expect(requests.map((r) => r.url)).toEqual(
            expect.arrayContaining(['/i18n/es-US/onboarding.h2.json', '/i18n/en-US/onboarding.h1.json']),
        );
        expect(i18n.getResourceBundle('es-US', 'onboarding')).toEqual(SPARSE);
        expect(host.querySelector('[data-slot]')).toBeNull();
        expect(rawKeysIn(host)).toEqual([]);
    });
}

it('shows nothing for a locale at 100% through its fallbacks whose fallbacks failed, never the missing keys', async () => {
    // es-US's own file is sparse; es-419's would fill it (coverage 1), but es-419's and en-US's fail.
    stubFetch((url) =>
        url.includes('/es-US/')
            ? Promise.resolve(Response.json(SPARSE))
            : Promise.reject(new TypeError('Failed to fetch')),
    );
    const complete = structuredClone({ ...page, locale: 'es-US' });
    complete.manifest.locales['es-US']!.coverage = 1;
    complete.manifest.locales['es-419'] = { coverage: 1, ns: { onboarding: { hash: 'h4', sourceHash: 'h4' } } };
    const i18n = pageInstance(complete);
    (i18n.services.backendConnector as unknown as { maxRetries: number }).maxRetries = 0;
    act(() =>
        root.render(
            <I18nextProvider i18n={i18n}>
                <Title slot="chain" />
            </I18nextProvider>,
        ),
    );
    await settle(i18n);
    expect(requests.map((r) => r.url)).toEqual(
        expect.arrayContaining([
            '/i18n/es-US/onboarding.h2.json',
            '/i18n/es-419/onboarding.h4.json',
            '/i18n/en-US/onboarding.h1.json',
        ]),
    );
    expect(host.querySelector('[data-slot]')).toBeNull();
    expect(rawKeysIn(host)).toEqual([]);
});

it('shows nothing for a sparse locale while en-US’s retry is on its way', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
    let retrying = false;
    stubFetch((url) =>
        url.includes('/es-US/')
            ? Promise.resolve(Response.json(SPARSE))
            : retrying
              ? new Promise<Response>(() => {})
              : Promise.reject(new TypeError('Failed to fetch')),
    );
    const i18n = pageInstance(structuredClone({ ...page, locale: 'es-US' }));
    (i18n.services.backendConnector as unknown as { maxRetries: number }).maxRetries = 0;
    const show = () =>
        act(() =>
            root.render(
                <I18nextProvider i18n={i18n}>
                    <Title key={String(retrying)} slot="sparse" />
                </I18nextProvider>,
            ),
        );
    show();
    await settle(i18n);
    // The next page retries; a component mounts while the retry is pending.
    retrying = true;
    await act(async () => vi.advanceTimersByTime(RETRY_AFTER_MS + 10));
    act(() => retryFailedNamespaces(i18n));
    show();
    await settle(i18n);
    expect(host.querySelector('[data-slot]')).toBeNull();
    expect(rawKeysIn(host)).toEqual([]);
});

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
