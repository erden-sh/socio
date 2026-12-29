import { describe, expect, test } from 'vitest';

import { arrangeHome } from '@socio/shared/home/arrange';
import { defaultHomeLayout, homeLayoutSchema, type HomeLayout } from '@socio/shared/home/layout';
import { rebaseHome } from '@socio/shared/home/rebase';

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
    const change = (next: HomeLayout) => ({ base, next, seen: null });

    test('with nothing else in between, the change is saved as it was made', () => {
        const next = resized(base, 'resume', 40);
        expect(rebaseHome(change(next), null)).toBe(next);
    });

    test('changes to different blocks are both kept', () => {
        const theirs = resized(base, 'waiting', 30);
        const result = rebaseHome(change(resized(base, 'resume', 40)), theirs);
        expect([heightOf(result, 'waiting'), heightOf(result, 'resume')]).toEqual([30, 40]);
    });

    test('on the same block, the later gesture wins', () => {
        const result = rebaseHome(change(resized(base, 'resume', 40)), resized(base, 'resume', 30));
        expect(heightOf(result, 'resume')).toBe(40);
    });

    test('moves of different blocks are both kept', () => {
        const theirs = moved(base, 'upcoming', 0);
        const result = rebaseHome(change(moved(base, 'ask', 3)), theirs);
        expect(ids(result)).toEqual(['upcoming', 'shortcuts', 'waiting', 'resume', 'ask', 'assigned-issues']);
    });

    test('a block removed elsewhere stays removed when it is moved here', () => {
        const result = rebaseHome(change(moved(base, 'resume', 0)), removed(base, 'resume'));
        expect(ids(result)).not.toContain('resume');
        expect(homeLayoutSchema.safeParse(result).success).toBe(true);
    });

    test('a removal here holds over a change made elsewhere', () => {
        const result = rebaseHome(change(removed(base, 'resume')), resized(base, 'resume', 30));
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
        const result = rebaseHome(change(add(base, 'https://a.example')), add(base, 'https://b.example'));
        expect(result!.widgets.filter((widget) => widget.type === 'link')).toHaveLength(2);
        expect(homeLayoutSchema.safeParse(result).success).toBe(true);
    });

    test('back to the default is meant whole', () => {
        expect(rebaseHome({ base, next: null }, resized(base, 'resume', 30))).toBeNull();
    });

    test('a drag on the canvas moves only the block that was dragged', () => {
        const from = onCanvas(base);
        const theirs = onCanvas(base, { waiting: 500 });
        const next = onCanvas(base, { resume: 900 });
        const result = rebaseHome({ base: from, next, seen: from }, theirs);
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
