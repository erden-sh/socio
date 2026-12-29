// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { defaultHomeLayout, type HomeLayout, type StoredHomeLayout } from '@socio/shared/home/layout';

import { boxedDoc, canvasDoc } from '../src/shell/home-now/surface/documents';
import { pack, type Item, type Rect } from '../src/shell/home-now/surface/geometry';
import { drawnLayout, placements, useLayoutDoc } from '../src/shell/home-now/surface/model';
import { useGesture, type SurfaceNow } from '../src/shell/home-now/surface/use-gesture';

// A gesture that ends after the page changed under it (socio-196): the real hooks, from
// the press to the release.
declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const WIDTH = 1000;
const rectOf = (layout: HomeLayout, id: string): Rect => {
    const place = layout.canvas?.find((item) => item.id === id);
    return place ?? { x: 0, y: layout.widgets.findIndex((widget) => widget.id === id) * 220, w: 480, h: 200 };
};

const pressed = (pointerType: string) => ({
    button: 0,
    pointerType,
    pointerId: 1,
    clientX: 10,
    clientY: 10,
    preventDefault: () => {},
    stopPropagation: () => {},
});

function surface(stored: StoredHomeLayout, phone = false) {
    let press!: ReturnType<typeof useGesture>['press'];
    function Probe({ at }: { at: StoredHomeLayout }) {
        const doc = useLayoutDoc(at, () => {});
        const shown = drawnLayout(doc.stored);
        const canvas = shown.mode === 'canvas';
        const items: Item[] = placements(shown).map((item) => ({ id: item.id, x: item.x, span: item.span, h: 200 }));
        const resting = pack(items, WIDTH, phone);
        const live = useRef<SurfaceNow>(undefined as never);
        live.current = {
            items,
            resting,
            canvas,
            width: WIDTH,
            phone,
            shownDoc: shown,
            canvasRect: (id) => rectOf(shown, id),
            apart: [],
            aside: () => new Map(),
            materialized: () =>
                canvas ? canvasDoc(shown, items, (id) => rectOf(shown, id)) : boxedDoc(shown, resting.order, phone),
            stored: doc.stored,
        };
        const view = useRef(document.createElement('div'));
        press = useGesture({
            view,
            live,
            toWorld: (x, y) => ({ x, y }),
            zoom: { get: () => 1 },
            setPending: () => {},
            setSaid: () => {},
            setSelected: () => {},
            editing: true,
            handlers: { add: () => {}, commit: doc.commit, label: () => 'Moved' },
        }).press;
        return null;
    }
    const root = createRoot(document.createElement('div'));
    const show = (at: StoredHomeLayout) => act(async () => root.render(<Probe at={at} />));
    const pointer = (type: string, x: number, y: number) =>
        act(async () => {
            const event = new MouseEvent(type, { clientX: x, clientY: y });
            window.dispatchEvent(Object.assign(event, { pointerId: 1 }));
            await new Promise((done) => setTimeout(done, 0));
        });
    return {
        open: () => show(stored),
        show,
        /** A finger held on a block until it is picked up, drifting that much on the way. */
        press: async (id: string, drift = 0) => {
            await act(async () => press({ ...pressed('touch'), target: document.createElement('div') } as never, id));
            await pointer('pointermove', 10, 10 + drift);
            await act(() => new Promise((done) => setTimeout(done, 450)));
        },
        /** The finger moves, and stays long enough for the others to make way. */
        slide: async (y: number) => {
            await pointer('pointermove', 10, y);
            await act(() => new Promise((done) => setTimeout(done, 150)));
        },
        lift: (y = 10) => pointer('pointerup', 10, y),
        /** A mouse press on a block, and a first move that starts the gesture. */
        hold: async (id: string, edge?: 's' | 'e') => {
            await act(async () =>
                press({ ...pressed('mouse'), target: document.createElement('div') } as never, id, edge),
            );
            await pointer('pointermove', 90, 90);
        },
        release: () => pointer('pointerup', 90, 90),
        close: () => act(() => root.unmount()),
    };
}

let saved: HomeLayout[] = [];
function server() {
    saved = [];
    vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => {
        const sent = JSON.parse(init!.body as string) as { expectedRevision: number; layout: HomeLayout };
        saved.push(sent.layout);
        return new Response(JSON.stringify({ revision: sent.expectedRevision + 1, layout: sent.layout }));
    });
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => {});
}
afterEach(() => vi.unstubAllGlobals());

/** `waiting` put last in the boxed order, and `resume` taken off. */
const elsewhere = (layout: HomeLayout): HomeLayout => ({
    ...layout,
    widgets: layout.widgets.filter((widget) => widget.id !== 'resume'),
    boxed: [
        ...layout.boxed.filter((item) => item.id !== 'resume' && item.id !== 'waiting'),
        ...layout.boxed.filter((item) => item.id === 'waiting'),
    ],
    canvas: layout.canvas && layout.canvas.filter((item) => item.id !== 'resume'),
});
const onCanvas = (): HomeLayout => {
    const page = defaultHomeLayout();
    return canvasDoc({ ...page, mode: 'canvas' }, placements(page) as unknown as Item[], (id) => rectOf(page, id));
};

it.each([
    ['boxed', 'drag'],
    ['boxed', 'stretch'],
    ['canvas', 'drag'],
    ['canvas', 'stretch'],
])('keeps what changed elsewhere during a %s %s', async (mode, kind) => {
    server();
    const start = mode === 'canvas' ? onCanvas() : defaultHomeLayout();
    const page = surface({ revision: 1, layout: start });
    await page.open();
    await page.hold('waiting', kind === 'stretch' ? 's' : undefined);
    const theirs = elsewhere(start);
    await page.show({ revision: 2, layout: theirs });
    await page.release();
    expect(saved).toHaveLength(1);
    expect(saved[0]!.widgets.map((widget) => widget.id)).not.toContain('resume');
    if (mode === 'canvas' || kind === 'stretch') {
        expect(saved[0]!.boxed.map((item) => item.id).at(-1)).toBe('waiting');
    }
    page.close();
});

it.each([
    ['canvas', 'boxed'],
    ['boxed', 'canvas'],
])('puts nothing down when the %s turns %s under a held block', async (from, to) => {
    server();
    const boxed = defaultHomeLayout();
    const layouts = { boxed, canvas: onCanvas() } as Record<string, HomeLayout>;
    const page = surface({ revision: 1, layout: layouts[from]! });
    await page.open();
    await page.hold('waiting');
    await page.show({ revision: 2, layout: layouts[to]! });
    await page.release();
    expect(saved).toEqual([]);
    page.close();
});

it('changes nothing when a finger holds a block and lets go', async () => {
    server();
    const page = surface({ revision: 1, layout: defaultHomeLayout() }, true);
    await page.open();
    await page.press('waiting');
    await page.lift();
    expect(saved).toEqual([]);
    page.close();
});

it.each([
    ['s', { w: 2100, h: 300 }, 'w', 2100],
    ['e', { w: 480, h: 240 }, 'h', 240],
] as const)('leaves the other size alone on a canvas stretch to the %s', async (edge, size, kept, value) => {
    server();
    const start = onCanvas();
    const layout = {
        ...start,
        canvas: start.canvas!.map((item) => (item.id === 'waiting' ? { ...item, ...size } : item)),
    };
    const page = surface({ revision: 1, layout });
    await page.open();
    await page.hold('waiting', edge);
    await page.release();
    expect(saved[0]!.canvas!.find((item) => item.id === 'waiting')![kept]).toBe(value);
    page.close();
});

const orderOf = (layout: HomeLayout) => layout.boxed.map((item) => item.id);

it('counts no movement a finger made while still holding', async () => {
    server();
    const page = surface({ revision: 1, layout: defaultHomeLayout() }, true);
    await page.open();
    await page.press('waiting', 6);
    await page.lift(16);
    expect(saved).toEqual([]);
    page.close();
});

it.each([0, 6])('keeps a folded block in its place for a small move after a %s px drift', async (drift) => {
    server();
    const start = defaultHomeLayout();
    const page = surface({ revision: 1, layout: start }, true);
    await page.open();
    await page.press('waiting', drift);
    await page.slide(16 + drift);
    await page.lift(16 + drift);
    expect(orderOf(saved[0] ?? start)).toEqual(orderOf(start));
    page.close();
});

it.each([1, 2])('keeps a %s-column block that wide when it is stretched down', async (span) => {
    server();
    const start = defaultHomeLayout();
    const layout = {
        ...start,
        boxed: start.boxed.map((item) => (item.id === 'waiting' ? { ...item, x: 0, span } : item)),
    };
    const page = surface({ revision: 1, layout });
    await page.open();
    await page.hold('waiting', 's');
    await page.release();
    expect(saved[0]!.boxed.find((item) => item.id === 'waiting')!.span).toBe(span);
    page.close();
});

it.each([
    ['down', 90, 1],
    ['up', -70, -1],
])('counts all of a first quick movement %s the folded stack', async (_, by, way) => {
    server();
    const start = defaultHomeLayout();
    const page = surface({ revision: 1, layout: start }, true);
    await page.open();
    await page.press('waiting');
    await page.slide(10 + by);
    await page.lift(10 + by);
    const moved = orderOf(saved[0]!).indexOf('waiting') - orderOf(start).indexOf('waiting');
    expect(Math.sign(moved)).toBe(way);
    page.close();
});
