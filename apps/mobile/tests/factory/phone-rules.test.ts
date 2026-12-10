import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
    BUTTON_MIN_PT,
    BUTTON_SLOP,
    countsInWords,
    shownText,
    slopTo,
    TOUCH_TARGET_PT,
} from '../../src/factory/phone-rules';

// The Factory app's phone rules (memos/factory-backlog/MOBILE-INPUT-LIVE-POLISH.md): the rules
// themselves, then the factory screens' source, which must use the components that apply them.

const FACTORY = join(import.meta.dirname, '../../src/factory');
const sources = () =>
    readdirSync(FACTORY)
        .filter((file) => file.endsWith('.tsx'))
        .map((file) => ({ file, text: readFileSync(join(FACTORY, file), 'utf8') }));

describe('touch targets', () => {
    it('reach 48 pt: the shared button is drawn 44 pt, and the slop makes up the rest on every side', () => {
        expect(TOUCH_TARGET_PT).toBe(48);
        expect(BUTTON_MIN_PT + BUTTON_SLOP.top + BUTTON_SLOP.bottom).toBeGreaterThanOrEqual(TOUCH_TARGET_PT);
        expect(BUTTON_MIN_PT + BUTTON_SLOP.left + BUTTON_SLOP.right).toBeGreaterThanOrEqual(TOUCH_TARGET_PT);
        expect(slopTo(30)).toEqual({ top: 9, bottom: 9, left: 9, right: 9 });
        expect(slopTo(60)).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
    });

    it("hold the shared button's drawn size: a smaller button would need a bigger slop", () => {
        const button = readFileSync(join(import.meta.dirname, '../../src/ui/button.tsx'), 'utf8');
        // min-h-11 is 44 pt (Tailwind's 0.25 rem steps at 16 pt).
        expect(button).toContain("'min-h-11 ");
        expect(button).toContain('hitSlop={hitSlop}');
    });

    it('hold for text fields: the minimum height reaches the input, its border counted', () => {
        const field = readFileSync(join(import.meta.dirname, '../../src/ui/field.tsx'), 'utf8');
        expect(field).toContain('{ minHeight: minHeight - 2 }');
        const ui = readFileSync(join(FACTORY, 'phone-ui.tsx'), 'utf8');
        expect(ui).toContain('minHeight={TOUCH_TARGET_PT}');
    });

    it('are every factory button and field: no factory screen draws the bare shared Button or Field', () => {
        for (const { file, text } of sources()) {
            if (file === 'phone-ui.tsx') {
                continue;
            }
            expect(text, file).not.toMatch(/<Button\b/);
            expect(text, file).not.toMatch(/<Pressable\b/);
            expect(text, file).not.toMatch(/<Field\b/);
        }
    });
});

describe('never "null"', () => {
    it('shows the fallback for every kind of missing value', () => {
        for (const missing of [
            null,
            undefined,
            '',
            '  ',
            'null',
            'NULL',
            'undefined',
            Number.NaN,
            Number.POSITIVE_INFINITY,
        ]) {
            expect(shownText(missing, 'no session found')).toBe('no session found');
        }
    });

    it('shows a value as it is, zero included', () => {
        expect(shownText(0, 'unknown')).toBe('0');
        expect(shownText(' rog ', 'unknown')).toBe('rog');
        expect(shownText('Fix the null check', 'unknown')).toBe('Fix the null check');
    });
});

describe('words, not run-together counts', () => {
    it('says each count with what it counts, and leaves out the zeros', () => {
        expect(
            countsInWords(
                [
                    { count: 1, what: 'running' },
                    { count: 2, what: 'waiting for load' },
                    { count: 0, what: 'queued' },
                ],
                'free',
            ),
        ).toBe('1 running · 2 waiting for load');
    });

    it('says the idle word when every count is zero', () => {
        expect(countsInWords([{ count: 0, what: 'running' }], 'free')).toBe('free');
        expect(countsInWords([], 'free')).toBe('free');
    });
});

describe('wide content', () => {
    it('scrolls in its own box: every monospace text in a factory screen sits in a WideBox', () => {
        for (const { file, text } of sources()) {
            const lines = text.split('\n');
            lines.forEach((line, index) => {
                if (/<Text\b[^>]*\bmono\b/.test(line)) {
                    const before = `${lines[index - 1] ?? ''}${line}`;
                    expect(before, `${file}:${index + 1}`).toMatch(/<WideBox\b/);
                }
            });
            if (file !== 'phone-ui.tsx') {
                expect(text, file).not.toMatch(/<ScrollView\b[^>]*horizontal/);
            }
        }
    });
});
