/**
 * A change to a Home is what one gesture did, not the document it left: two
 * tabs (or a gesture and a socio's proposal) work from different copies, so
 * a save replays the change on whatever is stored now (socio-196).
 */
import { defaultHomeLayout, HOME_WIDGET_LIMIT, type HomeLayout } from './layout.js';

type Placed = { id: string };

/**
 * One change: `base` as the page had it before and `next` after it; null is
 * the default. `touched` names the blocks the person (or their socio) acted
 * on: whatever else differs between the two is the page rearranging around
 * them, and is not replayed. `seen` is the stored document the page was drawn from, where
 * that differs from `base` (which spells out every place the page worked
 * out).
 */
export interface HomeChange {
    base: HomeLayout | null;
    next: HomeLayout | null;
    touched: readonly string[];
    /** Those of them it meant to put elsewhere in the order; unset: all of them. */
    moved?: readonly string[];
    seen?: HomeLayout | null;
}

const sorted = (_: string, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries([...Object.entries(value)].sort(([a], [b]) => (a < b ? -1 : 1)))
        : value;
/** The same document, whatever order its keys came in. */
export const sameHome = (a: unknown, b: unknown) => JSON.stringify(a, sorted) === JSON.stringify(b, sorted);
const byId = <T extends Placed>(list: readonly T[]) => new Map(list.map((item) => [item.id, item]));

/**
 * One list of the document after the change, over `latest`. A block the
 * change removed goes; one it added is put in; one it touched is as the
 * change left it, moved if the change moved it (what the person just touched
 * wins). Every other block is as `latest` has it. A block removed elsewhere
 * stays removed: moving or stretching it doesn't bring it back.
 */
function merge<T extends Placed>(
    base: readonly T[],
    next: readonly T[],
    latest: readonly T[],
    touched: ReadonlySet<string>,
    meant: ReadonlySet<string> | undefined,
    /** For placements: the widgets the replay keeps. */
    kept?: ReadonlySet<string>,
): T[] {
    const before = byId(base);
    const after = byId(next);
    const stored = byId(latest);
    // A change that says what it meant to move is taken at its word: the neighbors it went past
    // may be ones it added or removed. Otherwise a touched block moved if it changed sides.
    const inBoth = (id: string) => before.has(id) && after.has(id) && stored.has(id);
    const was = base.map((item) => item.id).filter(inBoth);
    const now = next.map((item) => item.id).filter(inBoth);
    const earlier = new Map(was.map((id, index) => [id, index]));
    const crossed = (id: string, index: number) =>
        now.some((other, at) => other !== id && at < index !== earlier.get(other)! < earlier.get(id)!);
    const moved = new Set(now.filter((id, index) => (meant ? meant.has(id) : touched.has(id) && crossed(id, index))));
    /** What the change did to this block itself, where it differs from before. */
    const mine = (item: T) =>
        touched.has(item.id) && !sameHome(before.get(item.id), after.get(item.id)) ? after.get(item.id) : undefined;
    const result = latest
        .filter((item) => !(before.has(item.id) && !after.has(item.id)) && !moved.has(item.id))
        .map((item) => mine(item) ?? item);
    next.forEach((item, index) => {
        // New with this change; or a widget that had no stored place yet, which the change gave one.
        const added = !stored.has(item.id) && (!before.has(item.id) || (!!kept?.has(item.id) && !!mine(item)));
        if (!(added || moved.has(item.id)) || result.some((other) => other.id === item.id)) {
            return;
        }
        // After the nearest thing that came before it.
        let at = 0;
        for (let back = index - 1; back >= 0; back -= 1) {
            const found = result.findIndex((other) => other.id === next[back]!.id);
            if (found >= 0) {
                at = found + 1;
                break;
            }
        }
        result.splice(at, 0, moved.has(item.id) ? (mine(stored.get(item.id)!) ?? stored.get(item.id)!) : item);
    });
    return result;
}

/**
 * The widgets a Home may hold, of `widgets`: what is stored stays, and an
 * addition that no longer fits (the Home filled up elsewhere, or got its ask
 * box there) is left out.
 */
function fitting(widgets: HomeLayout['widgets'], stored: ReadonlySet<string>): HomeLayout['widgets'] {
    let room = HOME_WIDGET_LIMIT - widgets.filter((widget) => stored.has(widget.id)).length;
    let asked = widgets.some((widget) => widget.type === 'ask' && stored.has(widget.id));
    return widgets.filter((widget) => {
        if (stored.has(widget.id)) {
            return true;
        }
        if (room <= 0 || (widget.type === 'ask' && asked)) {
            return false;
        }
        room -= 1;
        asked ||= widget.type === 'ask';
        return true;
    });
}

/** The blocks a change added that `result`, its replay, has no room for. */
export function droppedBy({ base, next }: HomeChange, result: HomeLayout | null): string[] {
    if (!next || !result) {
        return [];
    }
    const known = new Set([...(base ?? defaultHomeLayout()).widgets, ...result.widgets].map((widget) => widget.id));
    return next.widgets.map((widget) => widget.id).filter((id) => !known.has(id));
}

/** `change` replayed on `latest`. */
export function rebaseHome(change: HomeChange, latest: HomeLayout | null): HomeLayout | null {
    const { base, next } = change;
    // Back to the default is meant whole; and with nothing else in between, so is the change.
    if (next === null || sameHome(change.seen === undefined ? base : change.seen, latest)) {
        return next;
    }
    const from = base ?? defaultHomeLayout();
    const onto = latest ?? defaultHomeLayout();
    const touched = new Set(change.touched);
    const meant = change.moved && new Set(change.moved);
    const widgets = fitting(
        merge(from.widgets, next.widgets, onto.widgets, touched, meant),
        new Set(onto.widgets.map((widget) => widget.id)),
    );
    const ids = new Set(widgets.map((widget) => widget.id));
    const placed = <T extends Placed>(list: T[]) => list.filter((item) => ids.has(item.id));
    // With no canvas stored there is nothing to merge into: the change's own is whole.
    const canvas = !onto.canvas
        ? next.canvas && placed(next.canvas)
        : placed(merge(from.canvas ?? [], next.canvas ?? from.canvas ?? [], onto.canvas, touched, meant, ids));
    return {
        ...onto,
        mode: next.mode === from.mode ? onto.mode : next.mode,
        widgets,
        boxed: placed(merge(from.boxed, next.boxed, onto.boxed, touched, meant, ids)),
        canvas,
    };
}
