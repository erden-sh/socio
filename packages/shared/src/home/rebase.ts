/**
 * A change to a Home is what one gesture did, not the document it left: two
 * tabs (or a gesture and a socio's proposal) work from different copies, so
 * a save replays the change on whatever is stored now (socio-196).
 */
import { defaultHomeLayout, type HomeLayout } from './layout.js';

type Placed = { id: string };

/**
 * One change: `base` as the page had it before and `next` after it; null is
 * the default. `seen` is the stored document the page was drawn from, where
 * that differs from `base` (which spells out every place the page worked
 * out).
 */
export interface HomeChange {
    base: HomeLayout | null;
    next: HomeLayout | null;
    seen?: HomeLayout | null;
}

const sorted = (_: string, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries([...Object.entries(value)].sort(([a], [b]) => (a < b ? -1 : 1)))
        : value;
/** The same document, whatever order its keys came in. */
export const sameHome = (a: unknown, b: unknown) => JSON.stringify(a, sorted) === JSON.stringify(b, sorted);
const byId = <T extends Placed>(list: readonly T[]) => new Map(list.map((item) => [item.id, item]));

/** The ids of the longest run that keeps its order in both lists. */
function kept(a: readonly string[], b: readonly string[]): Set<string> {
    const length = Array.from({ length: a.length + 1 }, () => Array<number>(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i -= 1) {
        for (let j = b.length - 1; j >= 0; j -= 1) {
            length[i]![j] =
                a[i] === b[j] ? length[i + 1]![j + 1]! + 1 : Math.max(length[i + 1]![j]!, length[i]![j + 1]!);
        }
    }
    const found = new Set<string>();
    for (let i = 0, j = 0; i < a.length && j < b.length;) {
        if (a[i] === b[j]) {
            found.add(a[i]!);
            i += 1;
            j += 1;
        } else if (length[i + 1]![j]! >= length[i]![j + 1]!) {
            i += 1;
        } else {
            j += 1;
        }
    }
    return found;
}

/**
 * One list of the document after the change, over `latest`. An item the
 * change removed goes; one it added, moved in the order or altered is as the
 * change left it (what the person just touched wins); the rest are as
 * `latest` has them. A widget removed elsewhere stays removed: moving or
 * stretching it doesn't bring it back.
 */
function merge<T extends Placed>(base: readonly T[], next: readonly T[], latest: readonly T[]): T[] {
    const before = byId(base);
    const after = byId(next);
    const stored = byId(latest);
    const order = kept(
        base.map((item) => item.id).filter((id) => after.has(id)),
        next.map((item) => item.id).filter((id) => before.has(id)),
    );
    const moved = new Set(next.filter((item) => before.has(item.id) && !order.has(item.id)).map((item) => item.id));
    const altered = (item: T) => !before.has(item.id) || !sameHome(before.get(item.id), item);
    const result = latest
        .filter((item) => !(before.has(item.id) && !after.has(item.id)) && !moved.has(item.id))
        .map((item) => {
            const mine = after.get(item.id);
            return mine && altered(mine) ? mine : item;
        });
    next.forEach((item, index) => {
        const placed = moved.has(item.id) || (!stored.has(item.id) && altered(item));
        if (!placed || result.some((other) => other.id === item.id)) {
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
        result.splice(at, 0, item);
    });
    return result;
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
    const widgets = merge(from.widgets, next.widgets, onto.widgets);
    const ids = new Set(widgets.map((widget) => widget.id));
    const placed = <T extends Placed>(list: T[]) => list.filter((item) => ids.has(item.id));
    // With no canvas stored there is nothing to merge into: the change's own is whole.
    const canvas = !onto.canvas
        ? next.canvas && placed(next.canvas)
        : placed(merge(from.canvas ?? [], next.canvas ?? from.canvas ?? [], onto.canvas));
    return {
        ...onto,
        mode: next.mode === from.mode ? onto.mode : next.mode,
        widgets,
        boxed: placed(merge(from.boxed, next.boxed, onto.boxed)),
        canvas,
    };
}
