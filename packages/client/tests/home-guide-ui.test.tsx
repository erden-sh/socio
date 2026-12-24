// @vitest-environment jsdom
import axe from 'axe-core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { State, WorkspaceState } from '@socio/shared/types';

import { offerAnchor } from '../src/modules/onboarding/Onboarding';

import { createTestRouter } from './helpers/app-router';

// CB-482: Home offers the getting-started guide from the header's Help
// button; its New chat button stays visible and reachable beside it, at a
// desktop width and a phone's. jsdom does no layout, so the boxes are
// given: the header's Help button, and Home's title row with New chat
// beside the title (desktop) or under it (narrow).
vi.mock('@copilotkit/react-core/v2', () => ({
    CopilotKitProvider: ({ children }: { children: unknown }) => children,
}));

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const state: State = {
    settings: { name: 'Brain', paused: false, researchAllowed: false, memoryAllowed: true },
    tasks: [],
    memories: [],
    mode: 'live',
    configured: true,
};
// A new person: no onboarding preferences, so Home offers the guide.
const workspace: WorkspaceState = {
    user: { id: 'alice', name: 'Alice', role: 'admin' },
    spaces: [{ id: 's1', name: 'Everyday', description: '', createdAt: 1 }],
    dots: [
        {
            id: 'd1',
            spaceId: 's1',
            spaceIds: ['s1'],
            name: 'Dot',
            instructions: 'Helps.',
            researchAllowed: false,
            memoryAllowed: false,
            createdAt: 1,
        },
    ],
    conversations: [],
    setup: { model: true, voice: false, telegram: 'not_configured', missing: [] },
    calls: [],
};
const respond = (path: string): [number, unknown] => {
    if (path === '/api/state') {
        return [200, state];
    }
    if (path === '/api/workspace') {
        return [200, workspace];
    }
    if (path === '/api/issues') {
        return [200, { issues: [], users: {} }];
    }
    if (path.startsWith('/api/learning/')) {
        return [200, []];
    }
    if (path === '/api/releases') {
        return [200, { current: '0.7.0', releases: [] }];
    }
    return [404, { error: 'Not found.' }];
};
// The chats New chat created (POST /api/conversations).
let created: unknown[] = [];
// The onboarding records saved (PATCH /api/preferences).
let saved: Record<string, unknown> = {};

/** A box as the browser would measure it. */
const box = (left: number, top: number, width: number, height: number) =>
    DOMRect.fromRect({ x: left, y: top, width, height });

/** Help's and Home's title row's boxes at a desktop width (1280) and a phone's (390), as measured on main. */
const layouts = {
    // New chat beside the title, right-aligned under Help: the offer covered it.
    desktop: {
        help: box(1180, 24, 36, 32),
        row: box(288, 96, 952, 60),
        offer: box(0, 0, 300, 171),
        window: [1280, 800],
    },
    // New chat under the title, at the left: the offer covered most of it.
    narrow: { help: box(340, 16, 36, 32), row: box(16, 80, 358, 108), offer: box(0, 0, 300, 171), window: [390, 844] },
    // A window too short for the offer below the row: it stays below, cut at
    // the edge, rather than flipping up over the header and New chat.
    short: { help: box(340, 16, 36, 32), row: box(16, 80, 358, 108), offer: box(0, 0, 300, 171), window: [390, 330] },
};

let root: Root;
let host: HTMLElement;
vi.setConfig({ testTimeout: 20_000 });

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    window.matchMedia = (query: string) =>
        ({
            matches: false,
            media: query,
            addEventListener: () => {},
            removeEventListener: () => {},
        }) as unknown as MediaQueryList;
    vi.stubGlobal(
        'ResizeObserver',
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    );
    created = [];
    saved = {};
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const path = new URL(input, 'http://app.test').pathname;
        if (path === '/api/preferences' && init?.method === 'PATCH') {
            saved = { ...saved, ...(JSON.parse(String(init.body)) as { onboarding: object }).onboarding };
            return Response.json({ dictation: null, onboarding: saved });
        }
        if (path === '/api/conversations' && init?.method === 'POST') {
            created.push(JSON.parse(String(init.body)));
            const chat = { id: 'c-new', dotId: 'd1', ownerId: 'alice', title: 'New chat', createdAt: 3 };
            return Response.json(chat);
        }
        const [status, body] = respond(path);
        return new Response(JSON.stringify(body), {
            status,
            headers: { 'Content-Type': 'application/json' },
        });
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

async function until(check: () => boolean, what: string) {
    for (const deadline = Date.now() + 10_000; Date.now() < deadline;) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${document.body.textContent}`);
}

/** Lays the page out as `layout` measures: the window, Help, Home's title row and the offer. */
function measure(layout: (typeof layouts)[keyof typeof layouts]) {
    const original = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this.matches('[data-slot="help-anchor"]')) {
            return layout.help;
        }
        if (this.matches('[data-offer-clear]')) {
            return layout.row;
        }
        if (this.matches('[data-radix-popper-content-wrapper]')) {
            return layout.offer;
        }
        return original.call(this);
    });
    // Its layout size too: Floating UI measures the offer by offsetWidth/offsetHeight.
    const offerSize = (this_: HTMLElement, side: 'width' | 'height', fallback: number) =>
        this_.matches('[data-radix-popper-content-wrapper], [data-tour="onboarding-offer"]')
            ? layout.offer[side]
            : fallback;
    const offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!.get!;
    const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!.get!;
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return offerSize(this, 'width', offsetWidth.call(this) as number);
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return offerSize(this, 'height', offsetHeight.call(this) as number);
    });
    // The window, which the offer flips or shifts to stay inside.
    const [width, height] = layout.window;
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(width);
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(height);
}

for (const [name, layout] of Object.entries(layouts)) {
    it(`keeps Home's New chat visible and reachable while it offers the guide, ${name} (CB-482)`, async () => {
        measure(layout);
        const router = createTestRouter('/');
        act(() => root.render(<RouterProvider router={router} />));
        await until(
            () =>
                !!host.querySelector('[data-slot="home"]') &&
                !!document.querySelector('[data-tour="onboarding-offer"]'),
            'Home with the guide',
        );
        const home = host.querySelector<HTMLElement>('[data-slot="home"]')!;
        const offer = document.querySelector<HTMLElement>('[data-tour="onboarding-offer"]')!;
        // The guide's own offer, unchanged: anchored to Help, Start or Skip;
        // a labeled region, not a popover with focus guards (socio-151).
        expect(offer.getAttribute('role')).toBe('region');
        expect(offer.dataset.slot).toBeUndefined();
        expect(offer.textContent).toContain('Find your way around Socio');
        expect([...offer.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual([
            'Start guide',
            'Skip',
        ]);
        // New chat is in Home's title row, rendered and enabled.
        const row = home.querySelector<HTMLElement>('[data-offer-clear]')!;
        const newChat = [...row.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'New chat');
        expect(newChat).toBeDefined();
        expect(newChat!.disabled).toBe(false);
        expect(offer.contains(newChat!)).toBe(false);
        // The offer opens below that row, so it can't cover New chat.
        const wrapper = offer.closest<HTMLElement>('[data-radix-popper-content-wrapper]')!;
        await until(() => /translate\([^,]+, -?[\d.]+px\)/.test(wrapper.style.transform), 'the offer placed');
        const top = Number(/translate\([^,]+, (-?[\d.]+)px\)/.exec(wrapper.style.transform)![1]);
        expect(offer.dataset.side).toBe('bottom');
        expect(top).toBeGreaterThanOrEqual(layout.row.bottom);
        expect(top).toBeGreaterThan(layout.help.bottom);
        expect(wrapper.offsetHeight).toBe(layout.offer.height);
        // A person's press comes at least a task after the offer shows up. Radix's
        // layer starts listening for presses outside it on the next task after it
        // mounts, and the offer can mount and be placed in the very render the
        // waits above return on; a press in that same task goes unseen (the CI
        // flake on main, 7a947e8). Let that one task pass, as a real press would.
        await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
        // A press on New chat, as a pointer makes it: the offer puts itself away
        // for good ("not now", socio-151) and the press still starts the chat.
        act(() => {
            newChat!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
            newChat!.click();
        });
        // Put away by the press itself, before the new chat opens on another page.
        expect(router.state.location.pathname).toBe('/');
        expect(document.querySelector('[data-tour="onboarding-offer"]')).toBeNull();
        await until(() => router.state.location.pathname === '/chats/c-new', 'the new chat');
        expect(created).toEqual([{ dotId: 'd1', title: expect.any(String) }]);
        expect(document.querySelector('[data-tour="onboarding-offer"]')).toBeNull();
        await until(
            () => (saved['getting-started'] as { status?: string } | undefined)?.status === 'dismissed',
            'the dismissal saved',
        );
    });
}

/** What Tab visits, in document order (no positive tabindex in the shell). */
const tabStops = () =>
    [
        ...document.querySelectorAll<HTMLElement>(
            'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
    ].filter((node) => node.tabIndex >= 0 && !(node as HTMLButtonElement).disabled);

it('leaves the first Tab to Skip to content and puts the offer right after Help (socio-151)', async () => {
    measure(layouts.desktop);
    const router = createTestRouter('/');
    act(() => root.render(<RouterProvider router={router} />));
    await until(() => !!document.querySelector('[data-tour="onboarding-offer"]'), 'the offer');
    const offer = document.querySelector<HTMLElement>('[data-tour="onboarding-offer"]')!;
    const stops = tabStops();
    // No focus guards at the page's edges: the first stop is Skip to content.
    expect(document.querySelector('[data-radix-focus-guard]')).toBeNull();
    expect(stops[0]?.dataset.slot).toBe('skip-to-content');
    // The offer's buttons come right after Help, so a keyboard reaches them.
    const help = document.querySelector<HTMLElement>('[data-part="help-menu-button"]')!;
    // The phone-width More button shares Help's spot; jsdom has no CSS to hide it at 1280.
    const desktop = stops.filter((node) => node.dataset.part !== 'header-overflow-button');
    const at = desktop.indexOf(help);
    expect(at).toBeGreaterThan(0);
    expect(desktop.slice(at + 1, at + 3).map((b) => b.textContent?.trim())).toEqual(['Start guide', 'Skip']);
    expect(offer.contains(document.activeElement)).toBe(false);
    const result = await axe.run(offer, { rules: { 'color-contrast': { enabled: false } } });
    expect(result.violations.map((v) => v.id)).toEqual([]);
    // Escape, with focus in the offer, closes it for good.
    act(() => desktop[at + 2]!.focus());
    act(() => {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.querySelector('[data-tour="onboarding-offer"]')).toBeNull();
    await until(
        () => (saved['getting-started'] as { status?: string } | undefined)?.status === 'dismissed',
        'the dismissal saved',
    );
});

it('anchors the offer under Help, below a title row only when the page has one (CB-482)', () => {
    const help = document.createElement('button');
    document.body.append(help);
    try {
        vi.spyOn(help, 'getBoundingClientRect').mockReturnValue(box(340, 16, 36, 32));
        // No title row (not Home): Help's own box, unchanged.
        expect(offerAnchor(help).getBoundingClientRect().toJSON()).toEqual(box(340, 16, 36, 32).toJSON());
        const row = document.createElement('div');
        row.setAttribute('data-offer-clear', '');
        document.body.append(row);
        // The row under the header: the anchor moves down to its bottom, Help's column kept.
        vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(box(16, 80, 358, 108));
        const below = offerAnchor(help).getBoundingClientRect();
        expect([below.left, below.right, below.top, below.bottom]).toEqual([340, 376, 16, 188]);
        // Scrolled up under the header: back to Help's own box.
        vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(box(16, -200, 358, 108));
        expect(offerAnchor(help).getBoundingClientRect().bottom).toBe(48);
        row.remove();
    } finally {
        help.remove();
    }
});
