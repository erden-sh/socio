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

function surface(stored: StoredHomeLayout) {
    let press!: ReturnType<typeof useGesture>['press'];
    function Probe({ at }: { at: StoredHomeLayout }) {
        const doc = useLayoutDoc(at, () => {});
        const shown = drawnLayout(doc.stored);
        const canvas = shown.mode === 'canvas';
        const items: Item[] = placements(shown).map((item) => ({ id: item.id, x: item.x, span: item.span, h: 200 }));
        const resting = pack(items, WIDTH, false);
        const live = useRef<SurfaceNow>(undefined as never);
        live.current = {
            items,
            resting,
            canvas,
            width: WIDTH,
            phone: false,
            shownDoc: shown,
            canvasRect: (id) => rectOf(shown, id),
            materialized: () =>
                canvas ? canvasDoc(shown, items, (id) => rectOf(shown, id)) : boxedDoc(shown, resting.order, false),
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
        /** A mouse press on a block, and a first move that starts the gesture. */
        hold: async (id: string, edge?: 's') => {
            const event = {
                button: 0,
                pointerType: 'mouse',
                pointerId: 1,
                clientX: 10,
                clientY: 10,
                preventDefault: () => {},
                stopPropagation: () => {},
            };
            await act(async () => press({ ...event, target: document.createElement('div') } as never, id, edge));
            await pointer('pointermove', 10, 90);
        },
        release: () => pointer('pointerup', 10, 90),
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
