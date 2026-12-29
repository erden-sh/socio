import { describe, expect, it } from 'vitest';

import { arrangeHome } from '@socio/shared/home/arrange';
import {
    BLOCK_MOST,
    overlaps,
    pushAside,
    pushDirection,
    type Box,
    type PushDirection,
} from '@socio/shared/home/collide';
import { defaultHomeLayout, type HomeLayout } from '@socio/shared/home/layout';

const box = (x: number, y: number, w = 200, h = 100): Box => ({ x, y, w, h });
const none = (all: Box[]) => all.every((a, i) => all.every((b, j) => i === j || !overlaps(a, b)));
/** The same numbers every run. */
function random(seed: number) {
    let state = seed;
    return (below: number) => {
        state = (state * 48_271) % 2_147_483_647;
        return state % below;
    };
}

describe('pushAside', () => {
    it('pushes a chain the way the block came, and only what it meets', () => {
        const rest = [
            ['a', box(300, 0)],
            ['b', box(520, 0)],
            ['far', box(300, 900)],
        ] as const;
        const moved = pushAside(rest, 'right', box(260, 0));
        expect(Object.fromEntries(moved)).toEqual({ a: box(480, 0), b: box(700, 0) });
        // Both lie under it, or under each other once the first has moved.
        expect(Object.fromEntries(pushAside(rest, 'left', box(380, 0)))).toEqual({ a: box(-60, 0), b: box(160, 0) });
        expect(pushAside(rest, 'down', box(300, 50)).get('a')).toEqual(box(300, 170));
        expect(pushAside(rest, 'up', box(300, -50)).get('a')).toEqual(box(300, -170));
    });

    it('leaves everything where it is once the hand has moved away', () => {
        expect(
            pushAside(
                [
                    ['a', box(300, 0)],
                    ['b', box(520, 0)],
                ],
                'right',
                box(0, 400),
            ).size,
        ).toBe(0);
    });

    it('takes the way the block travelled or grew', () => {
        expect(pushDirection(box(0, 0), box(300, 50))).toBe('right');
        expect(pushDirection(box(300, 0), box(0, 50))).toBe('left');
        expect(pushDirection(box(0, 0), box(20, 300))).toBe('down');
        expect(pushDirection(box(0, 300), box(20, 0))).toBe('up');
        expect(pushDirection(box(0, 0), box(0, 0, 400))).toBe('right');
        expect(pushDirection(box(0, 0), box(0, 0, 200, 300))).toBe('down');
    });

    it('never leaves two blocks on each other, however they started', () => {
        const next = random(7);
        for (let round = 0; round < 300; round += 1) {
            const boxes = Array.from(
                { length: 2 + next(30) },
                (_, i) => [`b${i}`, box(next(900), next(700), 80 + next(400), 60 + next(300))] as const,
            );
            const fixed = box(next(900), next(700), 80 + next(400), 60 + next(300));
            for (const way of ['left', 'right', 'up', 'down'] as PushDirection[]) {
                const moved = pushAside(boxes, way, fixed);
                expect(none([fixed, ...boxes.map(([id, at]) => moved.get(id) ?? at)])).toBe(true);
            }
        }
    });

    it('goes another way rather than past what a layout can hold', () => {
        const moved = pushAside([['a', box(9_900, 0)]], 'right', box(9_850, 0));
        expect(moved.get('a')!.x).toBeLessThanOrEqual(10_000);
        expect(overlaps(moved.get('a')!, box(9_850, 0))).toBe(false);
    });
});

it('always finds room: on a grid where no one way is long enough, whatever size they came in', () => {
    const fits = (boxes: (readonly [string, Box])[], fixed?: Box) => {
        const moved = pushAside(boxes, 'down', fixed);
        const after = boxes.map(([id, at]) => moved.get(id) ?? at);
        expect(none(fixed ? [fixed, ...after] : after)).toBe(true);
        expect(after.every((at) => Math.abs(at.x) <= 10_000 && Math.abs(at.y) <= 10_000)).toBe(true);
        expect(after.every((at) => at.w <= BLOCK_MOST && at.h <= BLOCK_MOST)).toBe(true);
    };
    const piled = (count: number, w: number, h: number) =>
        Array.from({ length: count }, (_, i) => [`b${i}`, box(0, 0, w, h)] as const);
    // A Home's most blocks, at their largest, around one more being put down.
    fits(piled(40, BLOCK_MOST, BLOCK_MOST), box(-9_000, -9_000, BLOCK_MOST, BLOCK_MOST));
    fits([...piled(6, 6000, 9980), ...piled(6, 6600, 7000).map(([id, at]) => [`c${id}`, at] as const)]);
    fits(piled(28, 10_000, 10_000));
});

it('widens a block through arrange_home without laying it on its neighbor', () => {
    const layout: HomeLayout = {
        ...defaultHomeLayout(),
        mode: 'canvas',
        canvas: [
            { id: 'waiting', x: 0, y: 0, w: 400, h: 200 },
            { id: 'resume', x: 420, y: 0, w: 400, h: 200 },
        ],
    };
    const done = arrangeHome(layout, [{ op: 'width', place: 'waiting', columns: 8 }]);
    expect(done.layout.canvas).toEqual([
        { id: 'waiting', x: 0, y: 0, w: 640, h: 200 },
        { id: 'resume', x: 660, y: 0, w: 400, h: 200 },
    ]);
    expect(done.touched).toEqual(['waiting', 'resume']);
});
