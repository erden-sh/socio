/**
 * The value axis of a chart (CB-452): round ticks and bar shapes, shared
 * by every chart that draws in plain SVG (`@socio/plugin-ui`'s
 * `SeriesChart`, on pages, in chats, on Operations and in dashboard blocks).
 */

/** Tick steps per power of ten: pages' and Operations' charts. */
export const PAGE_STEPS = [1, 2, 5, 10] as const;
/** Dashboard blocks' steps: 1, 2, 2.5 and 5 × 10ⁿ. */
export const BLOCK_STEPS = [1, 2, 2.5, 5, 10] as const;

/** The most ticks one axis gets, whatever the range and step. */
const MAX_TICKS = 101;

/**
 * Round axis ticks (0, 250, 500…) covering min..max, about `count` steps
 * apart. `steps` are the multiples of a power of ten a step may be.
 *
 * Always at least two finite, distinct, increasing ticks, the first at or
 * below min and the last at or above max, and never more than 101: where
 * round ticks can't be made (a step or bound that overflows, or rounding
 * that collapses them), the axis is just [min, max]. Nonfinite input gets 0..1.
 */
export function niceTicks(min: number, max: number, count = 4, steps: readonly number[] = PAGE_STEPS) {
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
        return [0, 1];
    }
    if (min > max) {
        [min, max] = [max, min];
    }
    if (min === max) {
        if (min === 0) {
            max = 1;
        } else if (min > 0) {
            min = 0;
        } else {
            max = 0;
        }
    }
    const raw = (max - min) / count;
    const magnitude = 10 ** Math.floor(Math.log10(raw));
    const step = stepFor(raw / magnitude, steps) * magnitude;
    const lo = Math.floor(min / step) * step;
    const hi = Math.ceil(max / step) * step;
    const span = Math.round((hi - lo) / step);
    if (!Number.isFinite(step) || step <= 0 || !Number.isFinite(lo) || !Number.isFinite(hi) || !(span >= 1)) {
        return [min, max];
    }
    // By index and bounded: a float step can be too small to advance a large lo.
    const ticks: number[] = [];
    for (let i = 0; i <= Math.min(span, MAX_TICKS - 1); i++) {
        const tick = Math.round(lo / step + i) * step;
        if (Number.isFinite(tick) && (ticks.length === 0 || tick > ticks[ticks.length - 1]!)) {
            ticks.push(tick);
        }
    }
    if (
        ticks.length < 2 ||
        ticks[0]! > min ||
        ticks[ticks.length - 1]! < max ||
        // The axis span is what callers divide by: keep it finite when the data's is.
        !Number.isFinite(ticks[ticks.length - 1]! - ticks[0]!)
    ) {
        return [min, max];
    }
    return ticks;
}

/**
 * The step for a raw step of `norm` (1 ≤ norm < 10): the pages' steps
 * round to the nearest (1.5 → 2); the blocks' never fall below it, so a
 * chart keeps about the ticks it asked for.
 */
function stepFor(norm: number, steps: readonly number[]) {
    if (steps === PAGE_STEPS) {
        return norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10;
    }
    return steps.find((step) => step >= norm - 1e-9) ?? 10;
}

/** A bar with a rounded data end (4px at most), square at the baseline. */
export function barPath(x: number, base: number, end: number, width: number, radius = 4) {
    const r = Math.min(radius, width / 2, Math.abs(base - end));
    if (end <= base) {
        return `M${x},${base}V${end + r}Q${x},${end} ${x + r},${end}H${x + width - r}Q${x + width},${end} ${x + width},${end + r}V${base}Z`;
    }
    return `M${x},${base}V${end - r}Q${x},${end} ${x + r},${end}H${x + width - r}Q${x + width},${end} ${x + width},${end - r}V${base}Z`;
}
