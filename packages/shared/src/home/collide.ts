/**
 * No two blocks of a canvas lie on each other (socio-196): the one being put
 * down stays, and what is under it moves aside, pushing what is under that.
 * Everything is worked out from where the blocks rest, so it all goes back
 * when the hand moves away.
 */
export interface Box {
    x: number;
    y: number;
    w: number;
    h: number;
}
export type PushDirection = 'left' | 'right' | 'up' | 'down';

/** The room left between a block and what it pushed. */
export const PUSH_GAP = 20;
/** How far out a canvas place may be stored. */
const LIMIT = 10_000;
/**
 * The widest and tallest a block is on the canvas. It makes room a certainty:
 * a Home's 40 blocks and the one being put down always fit on a grid of this
 * size, so there is no layout that can't be drawn apart.
 */
export const BLOCK_MOST = 2000;

/** Lies on it by more than rounding. */
export const overlaps = (a: Box, b: Box) =>
    Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.5 &&
    Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.5;

/** The way a block travelled, or grew, from `from` to `to`: what it meets goes the same way. */
export function pushDirection(from: Box, to: Box): PushDirection {
    const dx = to.x + to.w / 2 - (from.x + from.w / 2);
    const dy = to.y + to.h / 2 - (from.y + from.h / 2);
    if (Math.abs(dx) > Math.abs(dy)) {
        return dx > 0 ? 'right' : 'left';
    }
    return dy < 0 ? 'up' : 'down';
}

/** Where a box starts, going `way`: the nearer it is, the sooner it is placed. */
const lead: Record<PushDirection, (box: Box) => number> = {
    right: (box) => box.x,
    left: (box) => -(box.x + box.w),
    down: (box) => box.y,
    up: (box) => -(box.y + box.h),
};
const past: Record<PushDirection, (box: Box, hit: Box) => Box> = {
    right: (box, hit) => ({ ...box, x: hit.x + hit.w + PUSH_GAP }),
    left: (box, hit) => ({ ...box, x: hit.x - box.w - PUSH_GAP }),
    down: (box, hit) => ({ ...box, y: hit.y + hit.h + PUSH_GAP }),
    up: (box, hit) => ({ ...box, y: hit.y - box.h - PUSH_GAP }),
};

function push<T extends Box>(boxes: readonly (readonly [string, T])[], way: PushDirection, fixed?: Box) {
    const placed: Box[] = fixed ? [fixed] : [];
    const moved = new Map<string, T>();
    const order = [...boxes].sort(
        ([a, one], [b, two]) => lead[way](one) - lead[way](two) || one.x - two.x || one.y - two.y || (a < b ? -1 : 1),
    );
    for (const [id, box] of order) {
        let at: Box = box;
        // Each step goes further the same way, past one more of those placed: it ends.
        for (let hit = placed.find((other) => overlaps(other, at)); hit;) {
            at = past[way](at, hit);
            hit = placed.find((other) => overlaps(other, at));
        }
        placed.push(at);
        if (at !== box) {
            moved.set(id, at as T);
        }
    }
    return moved;
}

const within = (box: Box) => Math.abs(box.x) <= LIMIT && Math.abs(box.y) <= LIMIT;

/**
 * Where no one way is long enough: every box takes a cell of a grid that
 * spans what can be stored, in the order they are in, around `fixed`.
 */
function onGrid<T extends Box>(boxes: readonly (readonly [string, T])[], fixed?: Box) {
    const step = BLOCK_MOST + PUSH_GAP;
    const across = Math.floor((2 * LIMIT) / step) + 1;
    const moved = new Map<string, T>();
    let cell = 0;
    for (const [id, box] of [...boxes].sort(
        ([a, one], [b, two]) => one.y - two.y || one.x - two.x || (a < b ? -1 : 1),
    )) {
        let at: T;
        do {
            at = { ...box, x: -LIMIT + (cell % across) * step, y: -LIMIT + Math.floor(cell / across) * step };
            cell += 1;
        } while (fixed && overlaps(fixed, at));
        moved.set(id, at);
    }
    return moved;
}

/**
 * The boxes that move, and where to, so that none lies on another or on
 * `fixed`. They go `way`, or another way where that would take one further
 * than a layout can hold, or all onto a grid. None is larger than
 * `BLOCK_MOST`: one that came so is made so.
 */
export function pushAside<T extends Box>(
    boxes: readonly (readonly [string, T])[],
    way: PushDirection,
    fixed?: Box,
): Map<string, T> {
    const sized = boxes.map(([id, box]) =>
        box.w > BLOCK_MOST || box.h > BLOCK_MOST
            ? ([id, { ...box, w: Math.min(box.w, BLOCK_MOST), h: Math.min(box.h, BLOCK_MOST) }] as const)
            : ([id, box] as const),
    );
    const ways: PushDirection[] = [way, 'down', 'right', 'up', 'left'];
    let moved: Map<string, T> | undefined;
    for (const one of ways) {
        const tried = push(sized, one, fixed);
        if ([...tried.values()].every(within)) {
            moved = tried;
            break;
        }
    }
    moved ??= onGrid(sized, fixed);
    for (const [index, [id, box]] of sized.entries()) {
        // Made smaller where it stood: that is a change too.
        if (box !== boxes[index]![1] && !moved.has(id)) {
            moved.set(id, box);
        }
    }
    return moved;
}
