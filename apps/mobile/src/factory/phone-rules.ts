// The Factory app's phone rules (memos/factory-backlog/MOBILE-INPUT-LIVE-POLISH.md, measured on a 390 px
// phone in the Live PRs the app replaces), as plain rules Node tests hold. The components that apply
// them are phone-ui.tsx; tests/factory/phone-rules.test.ts checks the factory screens use them.
//
// - Touch targets are 48 pt at least.
// - Never "null" (or "undefined", or nothing) where a value should be.
// - Wide content (tables, logs, long ids of the person's own) scrolls inside its own box, never widens the page.
// - Words, not run-together counts: "1 running · 2 waiting for load", and an idle slot reads "free".

/** The smallest touch target, in points. */
export const TOUCH_TARGET_PT = 48;

/** The shared Button's own smallest height (src/ui/button.tsx, `min-h-11`): Apple's 44 pt. */
export const BUTTON_MIN_PT = 44;

export interface Slop {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
}

/** The touch area to add around something drawn `drawnPt` tall and wide to reach `TOUCH_TARGET_PT`. */
export function slopTo(drawnPt: number, targetPt = TOUCH_TARGET_PT): Slop {
    const side = Math.max(0, Math.ceil((targetPt - drawnPt) / 2));
    return { top: side, bottom: side, left: side, right: side };
}

/** What every factory button adds around itself: 44 pt drawn, 48 pt to touch. */
export const BUTTON_SLOP = slopTo(BUTTON_MIN_PT);

/** Text that never reads as a missing value. */
const MISSING = new Set(['', 'null', 'undefined', 'nan']);

/**
 * A value as text, or `fallback` when there is none: null, undefined, an empty or blank string, NaN, and
 * the words "null" and "undefined" (a value someone already turned into text) all read as `fallback`.
 */
export function shownText(value: string | number | null | undefined, fallback: string): string {
    if (value === null || value === undefined) {
        return fallback;
    }
    if (typeof value === 'number') {
        return Number.isFinite(value) ? String(value) : fallback;
    }
    const text = value.trim();
    return MISSING.has(text.toLowerCase()) ? fallback : text;
}

/** One count in a line of counts: how many, and what they are ("running", "waiting for load"). */
export interface Counted {
    readonly count: number;
    readonly what: string;
}

/**
 * Counts in words, joined with " · ", leaving out the ones that are zero: "1 running · 2 waiting for
 * load". With none at all, `none` ("free"). Never "1/2" or "1r2w".
 */
export function countsInWords(counts: readonly Counted[], none: string): string {
    const shown = counts.filter((part) => Number.isFinite(part.count) && part.count > 0);
    return shown.length === 0 ? none : shown.map((part) => `${part.count} ${part.what}`).join(' · ');
}
