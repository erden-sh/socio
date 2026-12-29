/**
 * Where every block of a Home is, as numbers (socio-196 feel prototype).
 * Boxed: an order, a column, a width in 12ths and a height; blocks float
 * up to the first free spot under their columns. Canvas: free rectangles.
 */
export const GAP = 20;
export const COLUMNS = 12;

export interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}
export interface Item {
    id: string;
    /** First column; unset: wherever it fits highest. */
    x?: number;
    span: number;
    h: number;
}
export interface Packed {
    rects: Map<string, Rect>;
    /** Reading order (top to bottom, then left to right), with the column each landed in. */
    order: Item[];
    height: number;
}

export const columnWidth = (width: number) => (width - GAP * (COLUMNS - 1)) / COLUMNS;

export function pack(items: readonly Item[], width: number, phone: boolean): Packed {
    const column = columnWidth(width);
    const skyline = Array<number>(COLUMNS).fill(0);
    const rects = new Map<string, Rect>();
    const placed: (Item & { x: number })[] = [];
    let height = 0;
    for (const item of items) {
        const span = phone ? COLUMNS : item.span;
        const top = (at: number) => Math.max(...skyline.slice(at, at + span));
        let col = 0;
        if (!phone && item.x !== undefined) {
            col = Math.min(item.x, COLUMNS - span);
        } else {
            for (let at = 1; at <= COLUMNS - span; at += 1) {
                col = top(at) < top(col) ? at : col;
            }
        }
        const rect = {
            x: phone ? 0 : col * (column + GAP),
            y: top(col),
            w: phone ? width : span * column + (span - 1) * GAP,
            h: item.h,
        };
        rects.set(item.id, rect);
        placed.push({ ...item, x: col });
        skyline.fill(rect.y + rect.h + GAP, col, col + span);
        height = Math.max(height, rect.y + rect.h);
    }
    const order = placed.toSorted((a, b) => rects.get(a.id)!.y - rects.get(b.id)!.y || a.x - b.x);
    return { rects, order, height };
}

/**
 * Where a dragged block would land: its column from where it is held, and
 * its place in the order that puts it nearest the pointer. `previous` is
 * kept unless another place is clearly nearer, so slots don't flicker.
 */
export function placeDragged(
    others: readonly Item[],
    dragged: Item,
    at: { x: number; y: number },
    width: number,
    phone: boolean,
    previous?: number,
): { index: number; items: Item[] } {
    const column = columnWidth(width);
    const col = phone ? 0 : Math.max(0, Math.min(COLUMNS - dragged.span, Math.round(at.x / (column + GAP))));
    const moving = { ...dragged, x: col };
    const tried = Array.from({ length: others.length + 1 }, (_, index) => {
        const items = [...others.slice(0, index), moving, ...others.slice(index)];
        const cost = Math.abs(pack(items, width, phone).rects.get(dragged.id)!.y - at.y);
        return { index, items, cost };
    });
    // Equal landings: the later place in the order, which pushes fewer blocks down.
    const best = tried.reduce((a, b) => (b.cost <= a.cost ? b : a));
    const kept = previous === undefined ? undefined : tried[previous];
    return kept && kept.cost <= best.cost + 28 ? kept : best;
}

export interface Guide {
    axis: 'x' | 'y';
    at: number;
}

/** A free block's place, pulled onto a neighbor's edge or middle when close, else onto a fine grid. */
export function snap(rect: Rect, others: readonly Rect[], reach: number): { x: number; y: number; guides: Guide[] } {
    const guides: Guide[] = [];
    const along = (axis: 'x' | 'y') => {
        const size = axis === 'x' ? rect.w : rect.h;
        let best: { delta: number; at: number } | undefined;
        for (const other of others) {
            const start = other[axis];
            const length = axis === 'x' ? other.w : other.h;
            const lines = [start, start + length / 2, start + length];
            const mine = [0, size / 2, size];
            for (const [index, line] of [...lines, start + length + GAP, start - GAP].entries()) {
                for (const offset of index === 3 ? [0] : index === 4 ? [size] : mine) {
                    const delta = line - (rect[axis] + offset);
                    if (Math.abs(delta) <= reach && (!best || Math.abs(delta) < Math.abs(best.delta))) {
                        best = { delta, at: line };
                    }
                }
            }
        }
        if (best) {
            guides.push({ axis, at: best.at });
            return rect[axis] + best.delta;
        }
        return Math.round(rect[axis] / 8) * 8;
    };
    return { x: along('x'), y: along('y'), guides };
}

/** The zoom the canvas goes between by hand. */
export const ZOOM = { least: 0.01, most: 2 };

/** How far in from each edge of the canvas its floating controls reach. */
export interface Clear {
    top: number;
    right: number;
    bottom: number;
    left: number;
}
/** The room left around what is fitted, at the least. */
export const MARGIN = 48;
const AROUND: Clear = { top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN };

/** The zoom by hand, from `zoom`. A view fitted below the least never comes closer by zooming out. */
export const zoomBy = (zoom: number, factor: number) =>
    Math.max(Math.min(ZOOM.least, zoom), Math.min(ZOOM.most, zoom * factor));

/**
 * The part of a view so big that nothing covers, however little that leaves:
 * what is fitted gets smaller rather than lying under a control. There is
 * always some: the canvas has a least height, and what grows over it a most.
 */
export function openView(width: number, height: number, clear: Clear = AROUND) {
    const w = Math.max(1, width - clear.left - clear.right);
    const h = Math.max(1, height - clear.top - clear.bottom);
    return { x: clear.left, y: clear.top, w, h };
}

/** The camera that shows all of `all` in the open part of a view, at full size at most. */
export function fitCamera(all: Rect, width: number, height: number, clear: Clear = AROUND) {
    const open = openView(width, height, clear);
    // No floor: the zoom by hand stops at ZOOM.least, what must all be seen does not.
    const z = Math.min(1, open.w / all.w, open.h / all.h);
    return { x: open.x + (open.w - all.w * z) / 2 - all.x * z, y: open.y - all.y * z, z };
}

/** The camera that brings `rect` to the middle of the open part, at `zoom` or smaller if it needs that. */
export function revealCamera(rect: Rect, width: number, height: number, clear: Clear, zoom: number) {
    const open = openView(width, height, clear);
    const z = Math.min(zoom, fitCamera(rect, width, height, clear).z);
    return {
        x: open.x + open.w / 2 - (rect.x + rect.w / 2) * z,
        y: open.y + open.h / 2 - (rect.y + rect.h / 2) * z,
        z,
    };
}

export function bounds(rects: readonly Rect[]): Rect {
    if (!rects.length) {
        return { x: 0, y: 0, w: 1, h: 1 };
    }
    const x = Math.min(...rects.map((r) => r.x));
    const y = Math.min(...rects.map((r) => r.y));
    return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y };
}
