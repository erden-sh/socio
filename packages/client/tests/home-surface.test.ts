// @vitest-environment jsdom
import { describe, expect, it, test } from 'vitest';

import { defaultHomeLayout, type HomeLayout } from '@socio/shared/home/layout';

import { clearance } from '../src/shell/home-now/surface/clearance';
import { asideFor, round } from '../src/shell/home-now/surface/documents';
import {
    fitCamera,
    revealCamera,
    zoomBy,
    pack,
    placeDragged,
    snap,
    type Item,
    type Rect,
} from '../src/shell/home-now/surface/geometry';
import { drawnLayout, freeId } from '../src/shell/home-now/surface/model';
import { LayoutStore } from '../src/shell/home-now/surface/store';

const items: Item[] = [
    { id: 'ask', span: 12, h: 100 },
    { id: 'waiting', span: 6, h: 248 },
    { id: 'resume', span: 6, h: 360 },
    { id: 'issues', span: 6, h: 248 },
];
const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const overlapping = (rects: Rect[]) => rects.some((a, i) => rects.slice(i + 1).some((b) => overlap(a, b)));

describe('Home geometry', () => {
    test('blocks float up under their columns and never overlap', () => {
        const { rects } = pack(items, 960, false);
        expect(overlapping([...rects.values()])).toBe(false);
        expect(rects.get('issues')!.y).toBe(rects.get('waiting')!.y + 248 + 20);
        expect([...pack(items, 390, true).rects.values()].every((r) => r.x === 0 && r.w === 390)).toBe(true);
    });

    test('a dragged block lands where it is held, without overlap', () => {
        const frozen = pack(items, 960, false).order;
        const others = frozen.filter((item) => item.id !== 'issues');
        const dragged = frozen.find((item) => item.id === 'issues')!;
        for (const at of [
            { x: 0, y: 0 },
            { x: 500, y: 130 },
            { x: 0, y: 900 },
        ]) {
            const spot = placeDragged(others, dragged, at, 960, false);
            expect(overlapping([...pack(spot.items, 960, false).rects.values()])).toBe(false);
        }
    });

    test('a free block snaps to its neighbor’s edge', () => {
        const at = snap({ x: 104, y: 300, w: 100, h: 100 }, [{ x: 100, y: 0, w: 200, h: 100 }], 9);
        expect(at.x).toBe(100);
        expect(at.guides).toContainEqual({ axis: 'x', at: 100 });
    });
});

test('Fit shows the whole of a wide or tall canvas', () => {
    for (const all of [
        { x: -500, y: 0, w: 2000, h: 300 },
        { x: 0, y: -400, w: 300, h: 2000 },
        // As far apart as a stored layout may be.
        { x: -10_000, y: 0, w: 30_000, h: 300 },
        { x: 0, y: -10_000, w: 300, h: 30_000 },
    ]) {
        const { x, y, z } = fitCamera(all, 960, 700);
        expect(z).toBeLessThan(0.55);
        expect([x + all.x * z >= 0, x + (all.x + all.w) * z <= 960]).toEqual([true, true]);
        expect([y + all.y * z >= 0, y + (all.y + all.h) * z <= 700]).toEqual([true, true]);
    }
});

it('fits and reveals clear of whatever floats over the canvas', () => {
    const place = (element: Element, top: number, height: number, left = 0, width = 960) => {
        element.getBoundingClientRect = () => new DOMRect(left, top, width, height);
        return element as HTMLElement;
    };
    const view = place(document.createElement('div'), 100, 600);
    // A bar that wrapped, a popup grown tall above the zoom controls, and the gallery.
    for (const [covers, top, height] of [
        ['top', 100, 120],
        ['bottom', 660, 30],
        ['bottom', 500, 190],
        ['right', 164, 500],
    ] as const) {
        const over = place(document.createElement('div'), top, height);
        over.dataset.covers = covers;
        Object.defineProperty(over, 'offsetLeft', { value: 660 });
        document.body.append(over);
    }
    const clear = clearance(view);
    expect(clear).toEqual({ top: 136, right: 316, bottom: 216, left: 48 });
    const all = { x: 0, y: 0, w: 3000, h: 2000 };
    const { x, y, z } = fitCamera(all, 960, 600, clear);
    expect([x >= 48, x + all.w * z <= 960 - 316, y >= 136, y + all.h * z <= 600 - 216]).toEqual([
        true,
        true,
        true,
        true,
    ]);
    document.body.replaceChildren();
});

it('gets smaller, never under a control, in a view with little room left', () => {
    // A short window: the bar and the zoom controls leave 96 px of 312.
    const clear = { top: 80, right: 48, bottom: 136, left: 48 };
    const all = { x: 0, y: 0, w: 3000, h: 450 };
    for (const camera of [fitCamera(all, 936, 312, clear), revealCamera(all, 936, 312, clear, 1)]) {
        const { x, y, z } = camera;
        expect([x >= 48, x + all.w * z <= 936 - 48, y >= 80, y + all.h * z <= 312 - 136]).toEqual([
            true,
            true,
            true,
            true,
        ]);
    }
    // As large as a stored layout or card may be, below the least zoom by hand.
    for (const huge of [
        { x: -10_000, y: -10_000, w: 30_000, h: 30_000 },
        { x: 0, y: 0, w: 480, h: 10_000 },
    ]) {
        for (const { x, y, z } of [fitCamera(huge, 936, 312, clear), revealCamera(huge, 936, 312, clear, 1)]) {
            expect([x + huge.x * z >= 48, x + (huge.x + huge.w) * z <= 888]).toEqual([true, true]);
            expect([y + huge.y * z >= 80 - 1e-9, y + (huge.y + huge.h) * z <= 176 + 1e-9]).toEqual([true, true]);
        }
    }
    // Zoomed out already: bringing one into view zooms no closer.
    expect(revealCamera({ x: 0, y: 0, w: 100, h: 50 }, 936, 312, clear, 0.5).z).toBe(0.5);
});

it('never zooms in on a zoom out, even from a view fitted below the least by hand', () => {
    expect(zoomBy(0.0032, 0.8)).toBe(0.0032);
    expect(zoomBy(0.0032, 1.25)).toBeCloseTo(0.004);
    expect(zoomBy(0.011, 0.8)).toBe(0.01);
    expect(zoomBy(1, 1.25)).toBe(1.25);
    expect(zoomBy(1.9, 1.25)).toBe(2);
});

it('pushes on the places as they will be stored, so that saving puts nothing back on another', () => {
    const boxes = [['there', { x: 10_000, y: 0, w: 200, h: 100 }]] as const;
    const saved = (id: string, from: Rect, to: Rect) => {
        const pushed = asideFor(boxes, id, from, to)!;
        const rects = [round(id, to), ...boxes.map(([other, at]) => pushed.get(other) ?? at)];
        return overlapping(rects);
    };
    // Dropped past what can be stored: it lands on the block at the edge.
    expect(saved('held', { x: 9_000, y: 0, w: 200, h: 100 }, { x: 10_400, y: 0, w: 200, h: 100 })).toBe(false);
    // A stretch to a half pixel that only touches until it is rounded.
    const near = [['beside', { x: 241, y: 0, w: 200, h: 100 }]] as const;
    const to = { x: 0.5, y: 0, w: 240.5, h: 100 };
    const pushed = asideFor(near, 'held', { x: 20, y: 0, w: 221, h: 100 }, to)!;
    expect(overlapping([round('held', to), pushed.get('beside') ?? near[0][1]])).toBe(false);
});

const newer = (revision: number, layout: HomeLayout | null = null) => ({ revision, layout });
const conflict = () => Object.assign(new Error('stale'), { code: 'workspace.home_layout_conflict' });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const moveFirst = (id: string) => {
    const base = defaultHomeLayout();
    const next = { ...base, boxed: [...base.boxed].sort((a) => (a.id === id ? -1 : 0)) };
    return { base, next, touched: [id], seen: null };
};

describe('saving, one change at a time', () => {
    test('a save over a newer Home reads it and replays the change', async () => {
        const saves: number[] = [];
        let settled = 0;
        const store = new LayoutStore(
            undefined,
            {
                save: async (revision, layout) => {
                    saves.push(revision);
                    if (revision !== 5) {
                        throw conflict();
                    }
                    return newer(6, layout);
                },
                read: async () => newer(5),
                settled: () => (settled += 1),
            },
            () => {},
        );
        store.commit(moveFirst('upcoming'));
        await settle();
        expect([saves, settled, store.state]).toEqual([[0, 5], 1, 'saved']);
        expect(store.layout!.boxed[0]!.id).toBe('upcoming');
    });

    test('it gives up on a Home that keeps changing, and keeps the change', async () => {
        let revision = 0;
        let saves = 0;
        const store = new LayoutStore(
            undefined,
            {
                save: async () => {
                    saves += 1;
                    throw conflict();
                },
                read: async () => newer((revision += 1)),
                settled: () => {},
            },
            () => {},
        );
        store.commit(moveFirst('upcoming'));
        await settle();
        expect([saves, store.state]).toEqual([4, 'failed']);
        expect(store.layout!.boxed[0]!.id).toBe('upcoming');
    });

    test('an answer that arrives late never replaces a later copy', async () => {
        const answers: (() => void)[] = [];
        let fail = false;
        const store = new LayoutStore(
            undefined,
            {
                save: (revision, layout) =>
                    new Promise((resolve, reject) =>
                        answers.push(() => (fail ? reject(new Error('gone')) : resolve(newer(revision + 1, layout)))),
                    ),
                read: async () => undefined,
                settled: () => {},
            },
            () => {},
        );
        const later = { ...defaultHomeLayout(), widgets: [], boxed: [] };
        store.commit(moveFirst('upcoming'));
        store.adopt(newer(2, later));
        answers.shift()!();
        await settle();
        // Saved, and the copy read meanwhile still stands.
        expect([store.state, store.layout]).toEqual(['saved', later]);

        fail = true;
        store.commit(moveFirst('resume'));
        store.adopt(newer(9, { ...later, version: 2 } as unknown as HomeLayout));
        answers.shift()!();
        await settle();
        expect([store.state, store.layout]).toEqual(['newer', null]);
    });

    test('a later version adopted while a conflict is read stays protected', async () => {
        let answer = () => {};
        const store = new LayoutStore(
            undefined,
            {
                save: async () => {
                    throw Object.assign(new Error('stale'), { code: 'workspace.home_layout_conflict' });
                },
                read: () => new Promise((_, reject) => (answer = () => reject(new Error('offline')))),
                settled: () => {},
            },
            () => {},
        );
        store.commit(moveFirst('upcoming'));
        await settle();
        store.adopt(newer(9, { ...defaultHomeLayout(), version: 2 } as unknown as HomeLayout));
        answer();
        await settle();
        expect(store.state).toBe('newer');
    });

    test('changes made by one person are never sent after another signs in', async () => {
        let epoch = 1;
        const sent: number[] = [];
        let answer = () => {};
        const store = new LayoutStore(
            undefined,
            {
                save: (revision, layout) => {
                    sent.push(revision);
                    return new Promise((resolve) => (answer = () => resolve(newer(revision + 1, layout))));
                },
                read: async () => undefined,
                settled: () => {},
                epoch: () => epoch,
            },
            () => {},
        );
        store.commit(moveFirst('upcoming'));
        store.commit(moveFirst('resume'));
        epoch = 2;
        answer();
        await settle();
        expect(sent).toEqual([0]);
    });

    test('a change the server refuses as it is doesn’t hold up what follows', async () => {
        let calls = 0;
        const store = new LayoutStore(
            undefined,
            {
                save: async (revision, layout) => {
                    if ((calls += 1) === 1) {
                        throw Object.assign(new Error('no'), { code: 'workspace.home_layout_invalid' });
                    }
                    return newer(revision + 1, layout);
                },
                read: async () => undefined,
                settled: () => {},
            },
            () => {},
        );
        store.commit(moveFirst('upcoming'));
        store.commit(moveFirst('resume'));
        await settle();
        expect([store.state, store.layout?.boxed[0]?.id, calls]).toEqual(['saved', 'resume', 2]);
    });

    test('a Home from a later version is never written', async () => {
        let saves = 0;
        const later = { ...defaultHomeLayout(), version: 2 } as unknown as HomeLayout;
        const store = new LayoutStore(
            newer(1, later),
            { save: async () => newer((saves += 1)), read: async () => undefined, settled: () => {} },
            () => {},
        );
        store.commit(moveFirst('upcoming'));
        await settle();
        expect([saves, store.state, store.layout]).toEqual([0, 'newer', null]);
    });
});

test('a document from a later version is drawn as the default', () => {
    const later = { ...defaultHomeLayout(), version: 2, widgets: [] } as unknown as HomeLayout;
    expect(drawnLayout(later)).toEqual(defaultHomeLayout());
});

test('a place keeps its name as its id; a thing gets one of its own', () => {
    const layout = defaultHomeLayout();
    expect(freeId({ ...layout, widgets: [] }, 'waiting')).toBe('waiting');
    expect(freeId(layout, 'link')).toMatch(/^link-[a-z0-9]+$/);
});
