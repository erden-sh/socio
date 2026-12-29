import { BLOCK_MOST, pushAside, pushDirection } from '@socio/shared/home/collide';
import type { HomeLayout } from '@socio/shared/home/layout';

import type { Item, Rect } from './geometry';
import { placements } from './model';

const clampInt = (value: number, least: number) => Math.max(least, Math.min(10_000, Math.round(value)));
/** A canvas place as it is stored: whole px, within the document's bounds. */
export const round = (id: string, rect: Rect) => ({
    id,
    x: clampInt(rect.x, -10_000),
    y: clampInt(rect.y, -10_000),
    w: Math.min(BLOCK_MOST, clampInt(rect.w, 1)),
    h: Math.min(BLOCK_MOST, clampInt(rect.h, 1)),
});

/**
 * The blocks that move aside for one going from `from` to `to`, worked out on
 * the places as they will be stored: rounding after would put them back on
 * each other.
 */
export function asideFor(others: readonly (readonly [string, Rect])[], id: string, from: Rect, to: Rect) {
    const put = round(id, to);
    return pushAside<Rect>(
        others.map(([other, at]) => [other, round(other, at)] as const),
        pushDirection(from, put),
        put,
    );
}

/** The boxed document for an order the packer made, hidden widgets kept. */
export function boxedDoc(
    base: HomeLayout,
    order: readonly Item[],
    phone: boolean,
    resized?: { id: string; height?: number },
): HomeLayout {
    const before = new Map(placements(base).map((item) => [item.id, item]));
    const drawn = new Set(order.map((item) => item.id));
    const next = order.map((item) => {
        const old = before.get(item.id);
        const height = resized?.id === item.id ? resized.height : old?.height;
        return {
            id: item.id,
            // A phone only reorders: columns and widths stay as they are on a wide screen.
            ...(phone ? (old?.x === undefined ? {} : { x: old.x }) : { x: item.x! }),
            span: phone ? old!.span : item.span,
            ...(height ? { height } : {}),
        };
    });
    return { ...base, boxed: [...next, ...[...before.values()].filter((item) => !drawn.has(item.id))] };
}

/**
 * The canvas document: every drawn block pinned where it is (which puts right
 * any that were stored on top of another), and `moved` where they now go.
 */
export function canvasDoc(
    base: HomeLayout,
    drawn: readonly Item[],
    at: (id: string) => Rect,
    moved: readonly { id: string; rect: Rect }[] = [],
): HomeLayout {
    const rects = new Map(base.canvas?.map((item) => [item.id, item]));
    for (const item of drawn) {
        const stored = rects.get(item.id);
        const { x, y } = round(item.id, at(item.id));
        if (!stored) {
            rects.set(item.id, round(item.id, at(item.id)));
        } else if (stored.x !== x || stored.y !== y || stored.w > BLOCK_MOST || stored.h > BLOCK_MOST) {
            const w = Math.min(stored.w, BLOCK_MOST);
            rects.set(item.id, { ...stored, x, y, w, h: Math.min(stored.h, BLOCK_MOST) });
        }
    }
    for (const { id, rect } of moved) {
        rects.set(id, round(id, rect));
    }
    return { ...base, canvas: [...rects.values()] };
}
