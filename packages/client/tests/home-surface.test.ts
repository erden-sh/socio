import { describe, expect, test } from 'vitest';

import { defaultHomeLayout, type HomeLayout } from '@socio/shared/home/layout';

import { pack, placeDragged, snap, type Item, type Rect } from '../src/shell/home-now/surface/geometry';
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
