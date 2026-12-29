import { describe, expect, test } from 'vitest';

import { arrangeHome } from '@socio/shared/home/arrange';
import { defaultHomeLayout, homeLayoutSchema, type HomeLayout } from '@socio/shared/home/layout';
import { droppedBy, rebaseHome } from '@socio/shared/home/rebase';

// Changes to a Home (socio-196): replayed on a newer one, and asked of a socio.

/** The default with every place spelled out, as a page draws it. */
const drawn = (): HomeLayout => ({
    ...defaultHomeLayout(),
    boxed: defaultHomeLayout().boxed.map((item) => ({ ...item, x: 0 })),
});
const removed = (layout: HomeLayout, id: string): HomeLayout => ({
    ...layout,
    widgets: layout.widgets.filter((widget) => widget.id !== id),
    boxed: layout.boxed.filter((item) => item.id !== id),
});
const onCanvas = (layout: HomeLayout, ys: Record<string, number> = {}): HomeLayout => ({
    ...layout,
    canvas: layout.boxed.map((item, index) => ({ id: item.id, x: index * 100, y: ys[item.id] ?? 0, w: 80, h: 80 })),
});
const ids = (layout: HomeLayout | null) => layout!.boxed.map((item) => item.id);
const heightOf = (layout: HomeLayout | null, id: string) => layout!.boxed.find((item) => item.id === id)!.height;
const resized = (layout: HomeLayout, id: string, height: number): HomeLayout => ({
    ...layout,
    boxed: layout.boxed.map((item) => (item.id === id ? { ...item, height } : item)),
});
const moved = (layout: HomeLayout, id: string, to: number): HomeLayout => {
    const rest = layout.boxed.filter((item) => item.id !== id);
    rest.splice(
        to,
        0,
        layout.boxed.find((item) => item.id === id)!,
    );
    return { ...layout, boxed: rest };
};

describe('replaying a change on a Home that changed meanwhile', () => {
    const base = drawn();
    const change = (next: HomeLayout, ...touched: string[]) => ({ base, next, touched, seen: null });

    test('with nothing else in between, the change is saved as it was made', () => {
        const next = resized(base, 'resume', 40);
        expect(rebaseHome(change(next, 'resume'), null)).toBe(next);
    });

    test('changes to different blocks are both kept', () => {
        const theirs = resized(base, 'waiting', 30);
        const result = rebaseHome(change(resized(base, 'resume', 40), 'resume'), theirs);
        expect([heightOf(result, 'waiting'), heightOf(result, 'resume')]).toEqual([30, 40]);
    });

    test('on the same block, the later gesture wins', () => {
        const result = rebaseHome(change(resized(base, 'resume', 40), 'resume'), resized(base, 'resume', 30));
        expect(heightOf(result, 'resume')).toBe(40);
    });

    test('moves of different blocks are both kept', () => {
        const theirs = moved(base, 'upcoming', 0);
        const result = rebaseHome(change(moved(base, 'ask', 3), 'ask'), theirs);
        expect(ids(result)).toEqual(['upcoming', 'shortcuts', 'waiting', 'resume', 'ask', 'assigned-issues']);
    });

    test('a block removed elsewhere stays removed when it is moved here', () => {
        const result = rebaseHome(change(moved(base, 'resume', 0), 'resume'), removed(base, 'resume'));
        expect(ids(result)).not.toContain('resume');
        expect(homeLayoutSchema.safeParse(result).success).toBe(true);
    });

    test('a removal here holds over a change made elsewhere', () => {
        const result = rebaseHome(change(removed(base, 'resume'), 'resume'), resized(base, 'resume', 30));
        expect(ids(result)).not.toContain('resume');
    });

    test('blocks added in both places are both there, under their own ids', () => {
        const add = (layout: HomeLayout, url: string): HomeLayout => {
            const id = `link-${url.slice(8, 9)}`;
            return {
                ...layout,
                widgets: [...layout.widgets, { id, type: 'link', config: { url, title: '' } }],
                boxed: [...layout.boxed, { id, span: 4 }],
            };
        };
        const result = rebaseHome(change(add(base, 'https://a.example'), 'link-a'), add(base, 'https://b.example'));
        expect(result!.widgets.filter((widget) => widget.type === 'link')).toHaveLength(2);
        expect(homeLayoutSchema.safeParse(result).success).toBe(true);
    });

    test('only what was touched is replayed: a swap doesn’t undo a change to the other block', () => {
        const swap = change(moved(base, 'shortcuts', 0), 'shortcuts');
        const taller = rebaseHome(swap, resized(base, 'ask', 50));
        expect([ids(taller).slice(0, 2), heightOf(taller, 'ask')]).toEqual([['shortcuts', 'ask'], 50]);
        const sent = rebaseHome(swap, moved(base, 'ask', 5));
        expect([ids(sent)[0], ids(sent).at(-1)]).toEqual(['shortcuts', 'ask']);
    });

    test('a batch that moves one touched block past another keeps the move', () => {
        const batch = arrangeHome(defaultHomeLayout(), [
            { op: 'width', place: 'ask', columns: 6 },
            { op: 'move', place: 'shortcuts', to: 'top' },
        ]);
        const result = rebaseHome(
            { base: defaultHomeLayout(), next: batch.layout, touched: batch.touched, moved: batch.moved, seen: null },
            resized(defaultHomeLayout(), 'waiting', 30),
        );
        expect(ids(result).slice(0, 2)).toEqual(['shortcuts', 'ask']);
        expect([heightOf(result, 'waiting'), result!.boxed.find((item) => item.id === 'ask')!.span]).toEqual([30, 6]);
    });

    test('a block a batch only resized stays where another tab put it', () => {
        const batch = arrangeHome(defaultHomeLayout(), [
            { op: 'width', place: 'ask', columns: 6 },
            { op: 'move', place: 'shortcuts', to: 'top' },
        ]);
        const result = rebaseHome(
            { base: defaultHomeLayout(), next: batch.layout, touched: batch.touched, moved: batch.moved, seen: null },
            moved(defaultHomeLayout(), 'ask', 5),
        );
        expect([ids(result)[0], ids(result).at(-1)]).toEqual(['shortcuts', 'ask']);
        expect(result!.boxed.find((item) => item.id === 'ask')!.span).toBe(6);
    });

    test('a move meant past a block the change added, or one removed elsewhere, is kept', () => {
        const batch = arrangeHome(defaultHomeLayout(), [
            { op: 'add', place: 'issue-chart' },
            { op: 'move', place: 'upcoming', to: 'bottom' },
        ]);
        const change = { base: defaultHomeLayout(), ...batch, next: batch.layout, seen: null };
        const result = rebaseHome(change, moved(defaultHomeLayout(), 'upcoming', 0));
        expect(ids(result).slice(-2)).toEqual(['issue-chart', 'upcoming']);

        const before = base;
        const next = moved(before, 'resume', 2);
        const without = removed(moved(before, 'resume', 5), 'waiting');
        const kept = rebaseHome({ base: before, next, touched: ['resume'], moved: ['resume'], seen: null }, without);
        expect(ids(kept)).toEqual(['ask', 'shortcuts', 'resume', 'assigned-issues', 'upcoming']);
    });

    test('a resize of a block that had no stored place is kept', () => {
        const bare = { ...base, boxed: [] };
        const theirs = {
            ...bare,
            widgets: bare.widgets.map((widget) =>
                widget.id === 'waiting' ? { ...widget, config: { rows: 3 } } : widget,
            ),
        } as HomeLayout;
        const own = { base, next: resized(base, 'resume', 40), touched: ['resume'], moved: [], seen: bare };
        expect(rebaseHome(own, theirs)!.boxed).toEqual([expect.objectContaining({ id: 'resume', height: 40 })]);
        expect(rebaseHome(own, removed(theirs, 'resume'))!.boxed).toEqual([]);
    });

    test('a resize doesn’t undo a move of the same block made elsewhere', () => {
        const result = rebaseHome(change(resized(base, 'ask', 40), 'ask'), moved(base, 'ask', 5));
        expect([ids(result).at(-1), heightOf(result, 'ask')]).toEqual(['ask', 40]);
    });

    test('an addition that no longer fits is left out, and said', () => {
        const fill = (layout: HomeLayout, prefix: string, count: number): HomeLayout => {
            const added = Array.from({ length: count }, (_, index) => `${prefix}-${index}`);
            return {
                ...layout,
                widgets: [
                    ...layout.widgets,
                    ...added.map((id) => ({ id, type: 'link', config: { url: 'https://a.example', title: '' } })),
                ],
                boxed: [...layout.boxed, ...added.map((id) => ({ id, span: 4 }))],
            };
        };
        const full = fill(base, 'there', 34);
        const mine = change(fill(base, 'here', 1), 'here-0');
        const result = rebaseHome(mine, full);
        expect(homeLayoutSchema.safeParse(result).success).toBe(true);
        expect(droppedBy(mine, result)).toEqual(['here-0']);

        const bare = removed(base, 'ask');
        const box = (layout: HomeLayout, id: string): HomeLayout => ({
            ...layout,
            widgets: [...layout.widgets, { id, type: 'ask' }],
            boxed: [...layout.boxed, { id, span: 12 }],
        });
        const again = { base: bare, next: box(bare, 'ask'), touched: ['ask'], seen: null };
        const both = rebaseHome(again, box(bare, 'ask-2'));
        expect(homeLayoutSchema.safeParse(both).success).toBe(true);
        expect(droppedBy(again, both)).toEqual(['ask']);
    });

    test('back to the default is meant whole', () => {
        expect(rebaseHome({ base, next: null, touched: [] }, resized(base, 'resume', 30))).toBeNull();
    });

    test('a drag on the canvas moves only the block that was dragged', () => {
        const from = onCanvas(base);
        const theirs = onCanvas(base, { waiting: 500 });
        const next = onCanvas(base, { resume: 900 });
        const result = rebaseHome({ base: from, next, seen: from, touched: ['resume'] }, theirs);
        const y = (id: string) => result!.canvas!.find((item) => item.id === id)!.y;
        expect([y('waiting'), y('resume')]).toEqual([500, 900]);
    });
});

describe('what a socio may change', () => {
    test('moves, widths and additions apply to both placements', () => {
        const list = defaultHomeLayout().boxed;
        const free: HomeLayout = {
            ...defaultHomeLayout(),
            mode: 'canvas',
            canvas: list.map((item, index) => ({ id: item.id, x: 0, y: index * 120, w: 480, h: 100 })),
        };
        const { layout, applied, refused } = arrangeHome(free, [
            { op: 'move', place: 'upcoming', to: 'top' },
            { op: 'width', place: 'ask', columns: 4 },
            { op: 'add', place: 'issue-chart' },
        ]);
        expect([applied.length, refused.length]).toEqual([3, 0]);
        expect(ids(layout)[0]).toBe('upcoming');
        const place = (id: string) => layout.canvas!.find((item) => item.id === id)!;
        expect(place('upcoming').y).toBeLessThan(place('ask').y);
        expect(place('ask').w).toBe(320);
        expect(place('issue-chart')).toBeDefined();
    });

    test('where the canvas has no room left, the operation is refused and nothing moves', () => {
        const at = (id: string, x: number, y: number) => ({ id, x, y, w: 480, h: 100 });
        const edge: HomeLayout = {
            ...defaultHomeLayout(),
            mode: 'canvas',
            canvas: [at('ask', 10_000, 10_000), at('shortcuts', 0, -10_000), at('upcoming', 0, 0)],
        };
        for (const op of [
            { op: 'add', place: 'issue-chart' },
            { op: 'move', place: 'upcoming', to: 'top' },
            { op: 'move', place: 'upcoming', to: 'bottom' },
        ] as const) {
            const { layout, refused } = arrangeHome(edge, [op]);
            expect([refused.map((one) => one.why), layout]).toEqual([['no-room'], edge]);
        }
    });

    test('an operation that changes nothing is refused, and leaves the document as it was', () => {
        const layout = defaultHomeLayout();
        const moved = arrangeHome(layout, [{ op: 'move', place: 'ask', to: 'top' }]).layout;
        const again = arrangeHome(moved, [
            { op: 'move', place: 'ask', to: 'top' },
            { op: 'width', place: 'waiting', columns: 6 },
        ]);
        expect(again.refused.map((one) => one.why)).toEqual(['unchanged', 'unchanged']);
        expect(again.applied).toEqual([]);
        expect(again.layout).toBe(moved);
        const bare = { ...layout, boxed: [] };
        expect(arrangeHome(bare, [{ op: 'remove', place: 'issue-chart' }]).layout).toBe(bare);
    });

    test('what does nothing is said, and a type there are several of needs an id', () => {
        const two: HomeLayout = {
            ...defaultHomeLayout(),
            widgets: [
                { id: 'link-a', type: 'link', config: { url: 'https://a.example', title: '' } },
                { id: 'link-b', type: 'link', config: { url: 'https://b.example', title: '' } },
            ],
            boxed: [],
        };
        const { applied, refused } = arrangeHome(two, [
            { op: 'remove', place: 'link' },
            { op: 'remove', place: 'waiting' },
        ]);
        expect(applied).toEqual([]);
        expect(refused.map((one) => one.why)).toEqual(['several', 'not-on-home']);
        expect(refused[0]!.ids).toEqual(['link-a', 'link-b']);
    });
});

test.each([
    ['assigned-issues', 'bottom'],
    ['waiting', 'top'],
] as const)('a canvas move of %s to the %s holds where some blocks had no place kept', (id, to) => {
    const layout: HomeLayout = {
        ...defaultHomeLayout(),
        mode: 'canvas',
        canvas: ['waiting', 'resume'].map((block, index) => ({ id: block, x: index * 500, y: 2000, w: 480, h: 240 })),
    };
    const result = arrangeHome(layout, [{ op: 'move', place: id, to }]);
    expect(result.applied).toHaveLength(1);
    const places = result.layout.canvas!;
    // Every block now has a place, so none is drawn somewhere this can't know.
    expect(places.map((one) => one.id).sort()).toEqual(layout.widgets.map((one) => one.id).sort());
    const rest = places.filter((one) => one.id !== id).map((one) => one.y);
    const at = places.find((one) => one.id === id)!.y;
    expect(to === 'top' ? at < Math.min(...rest) : at > Math.max(...rest)).toBe(true);
});

test('a refused canvas move leaves the canvas as it was, whatever else applied', () => {
    const page = defaultHomeLayout();
    // Everything sits so low that there is no room under it for the blocks without a place.
    const layout: HomeLayout = {
        ...page,
        mode: 'canvas',
        canvas: [{ id: 'waiting', x: 0, y: 9_700, w: 480, h: 240 }],
    };
    const result = arrangeHome(layout, [
        { op: 'width', place: 'waiting', columns: 8 },
        { op: 'move', place: 'resume', to: 'bottom' },
    ]);
    expect(result.refused).toMatchObject([{ why: 'no-room' }]);
    expect(result.layout.canvas).toEqual([{ id: 'waiting', x: 0, y: 9_700, w: 640, h: 240 }]);
    expect(result.touched).toEqual(['waiting']);
});
