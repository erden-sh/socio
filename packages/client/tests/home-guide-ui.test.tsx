// @vitest-environment jsdom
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
    vi.stubGlobal('fetch', async (input: string) => {
        const [status, body] = respond(new URL(input, 'http://app.test').pathname);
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
    // The window, which the offer flips to stay inside.
    const [width, height] = layout.window;
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(width);
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(height);
}

for (const [name, layout] of Object.entries(layouts)) {
    it(`keeps Home's New chat visible and reachable while it offers the guide, ${name} (CB-482)`, async () => {
        measure(layout);
        act(() => root.render(<RouterProvider router={createTestRouter('/')} />));
        await until(
            () =>
                !!host.querySelector('[data-slot="home"]') &&
                !!document.querySelector('[data-tour="onboarding-offer"]'),
            'Home with the guide',
        );
        const home = host.querySelector<HTMLElement>('[data-slot="home"]')!;
        const offer = document.querySelector<HTMLElement>('[data-tour="onboarding-offer"]')!;
        // The guide's own offer, unchanged: anchored to Help, Start or Skip.
        expect(offer.dataset.slot).toBe('popover-content');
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
        await until(() => /translate\([^,]+, [\d.]+px\)/.test(wrapper.style.transform), 'the offer placed');
        const top = Number(/translate\([^,]+, ([\d.]+)px\)/.exec(wrapper.style.transform)![1]);
        expect(top).toBeGreaterThanOrEqual(layout.row.bottom);
        expect(top).toBeGreaterThan(layout.help.bottom);
        // A click on New chat reaches it, and the offer stays until put away.
        act(() => newChat!.click());
        expect(document.querySelector('[data-tour="onboarding-offer"]')).not.toBeNull();
    });
}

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
        expect([below.left, below.right, below.bottom]).toEqual([340, 376, 188]);
        // Scrolled up under the header: back to Help's own box.
        vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(box(16, -200, 358, 108));
        expect(offerAnchor(help).getBoundingClientRect().bottom).toBe(48);
        row.remove();
    } finally {
        help.remove();
    }
});
