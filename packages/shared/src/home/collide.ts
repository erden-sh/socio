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

/** The free place for `box` that `cost` likes best, against the edges of what is placed. */
function nearest(box: Box, placed: readonly Box[], cost: (x: number, y: number) => number) {
    const xs = [box.x, -LIMIT, ...placed.flatMap((o) => [o.x + o.w + PUSH_GAP, o.x - box.w - PUSH_GAP])];
    const ys = [box.y, -LIMIT, ...placed.flatMap((o) => [o.y + o.h + PUSH_GAP, o.y - box.h - PUSH_GAP])];
    let best: { at: Box; cost: number } | undefined;
    for (const x of xs) {
        for (const y of ys) {
            const at = { ...box, x, y };
            const its = cost(x, y);
            if ((!best || its < best.cost) && within(at) && !placed.some((other) => overlaps(other, at))) {
                best = { at, cost: its };
            }
        }
    }
    return best?.at;
}

/**
 * Where no one way is long enough: each box that lies on another goes to the
 * nearest free place beside those already there. Where that leaves one with
 * none, all of them are packed afresh from the far corner, the tallest first.
 * Undefined: they don't fit so either.
 */
function settle<T extends Box>(boxes: readonly (readonly [string, T])[], fixed?: Box) {
    const byPlace = [...boxes].sort(([a, one], [b, two]) => one.y - two.y || one.x - two.x || (a < b ? -1 : 1));
    const bySize = [...byPlace].sort(([, one], [, two]) => two.h - one.h || two.w - one.w);
    for (const packing of [false, true]) {
        const placed: Box[] = fixed ? [fixed] : [];
        const moved = new Map<string, T>();
        const done = (packing ? bySize : byPlace).every(([id, box]) => {
            const stays = !packing && within(box) && !placed.some((other) => overlaps(other, box));
            const at = stays
                ? box
                : nearest(
                      box,
                      placed,
                      packing ? (x, y) => y * 4 * LIMIT + x : (x, y) => Math.abs(x - box.x) + Math.abs(y - box.y),
                  );
            if (!at) {
                return false;
            }
            placed.push(at);
            if (at.x !== box.x || at.y !== box.y) {
                moved.set(id, at as T);
            }
            return true;
        });
        if (done) {
            return moved;
        }
    }
    return undefined;
}

/**
 * The boxes that move, and where to, so that none lies on another or on
 * `fixed`. They go `way`, or another way where that would take one further
 * than a layout can hold, or wherever there is room. Undefined: there is none,
 * and what asked must not be done.
 */
export function pushAside<T extends Box>(
    boxes: readonly (readonly [string, T])[],
    way: PushDirection,
    fixed?: Box,
): Map<string, T> | undefined {
    const ways: PushDirection[] = [way, 'down', 'right', 'up', 'left'];
    for (const one of ways) {
        const moved = push(boxes, one, fixed);
        if ([...moved.values()].every(within)) {
            return moved;
        }
    }
    return settle(boxes, fixed);
}
