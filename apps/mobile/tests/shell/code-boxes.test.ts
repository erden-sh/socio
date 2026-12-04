import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { codeToSubmit, readCodeField, SIGN_IN_CODE_GROUPS } from '../../src/net/sign-in-codes';
import {
    BOX_MAX_WIDTH,
    BOX_MIN_HEIGHT,
    cleanCode,
    codeBoxes,
    codeBoxesValue,
    codeBoxMetrics,
    codeLength,
} from '../../src/shell/code-boxes';
import { en } from '../helpers/words';

// The one-time code in boxes (CB-575, the web's shadcn/ui InputOTP): one hidden field holds the
// code, cleaned as it is typed or pasted; the boxes draw it; a whole code signs in once, with no
// button. The screens are read as source.

const src = (file: string) => readFileSync(join(import.meta.dirname, '../../src', file), 'utf8');

const shown = (code: string, groups: readonly number[], focused = true) =>
    codeBoxes(code, groups, focused).map((group) => group.map((box) => box.symbol || '·').join(''));
const activeAt = (code: string, groups: readonly number[]) =>
    codeBoxes(code, groups, true)
        .flat()
        .findIndex((box) => box.active);

describe('cleaning what is typed or pasted', () => {
    it('takes a sign-in code with or without its dash, spaces or case', () => {
        for (const pasted of ['ABCD-EFGH', 'abcd efgh', ' abcd - efgh ', 'AbCd–EfGh', 'ABCD‑EFGH', 'ab\ncd\tefgh']) {
            expect(cleanCode(pasted, 'letters')).toBe('ABCDEFGH');
        }
        // Symbols a code never uses are kept, so the screen can say why it isn't one.
        expect(cleanCode('abcd-efg0', 'letters')).toBe('ABCDEFG0');
        expect(en(readCodeField(cleanCode('abcd-efg0', 'letters')).hint)).toMatch(/never use 0, 1, I, L, O or U/);
    });

    it('keeps only the digits of a numeric code, so "123 456" and "123-456" fill every box', () => {
        for (const pasted of ['123 456', '123-456', ' 123 – 456 ', '123456', 'Code: 123-456.']) {
            expect(cleanCode(pasted, 'digits')).toBe('123456');
        }
        expect(cleanCode('12a', 'digits')).toBe('12');
    });
});

describe('the boxes', () => {
    it('are 4 – 4 for a sign-in code', () => {
        expect(SIGN_IN_CODE_GROUPS).toEqual([4, 4]);
        expect(codeLength(SIGN_IN_CODE_GROUPS)).toBe(8);
        expect(shown('', SIGN_IN_CODE_GROUPS)).toEqual(['····', '····']);
        expect(shown('ABCDE', SIGN_IN_CODE_GROUPS)).toEqual(['ABCD', 'E···']);
        expect(shown('ABCDEFGH', SIGN_IN_CODE_GROUPS)).toEqual(['ABCD', 'EFGH']);
        expect(shown('123456', [3, 3])).toEqual(['123', '456']);
    });

    it('highlight the box the next symbol goes into, the last once full, none without focus', () => {
        expect(activeAt('', SIGN_IN_CODE_GROUPS)).toBe(0);
        expect(activeAt('ABCD', SIGN_IN_CODE_GROUPS)).toBe(4);
        expect(activeAt('ABCDEFGH', SIGN_IN_CODE_GROUPS)).toBe(7);
        expect(activeAt('ABCDEFGHJK', SIGN_IN_CODE_GROUPS)).toBe(7);
        expect(
            codeBoxes('AB', SIGN_IN_CODE_GROUPS, false)
                .flat()
                .some((box) => box.active),
        ).toBe(false);
    });

    it('are one field to a screen reader, its value said symbol by symbol', () => {
        expect(codeBoxesValue('', SIGN_IN_CODE_GROUPS)).toBe('Empty, 8 characters');
        expect(codeBoxesValue('ABC', SIGN_IN_CODE_GROUPS)).toBe('A B C, 5 more');
        expect(codeBoxesValue('ABCDEFGH', SIGN_IN_CODE_GROUPS)).toBe('A B C D E F G H');
    });

    it('fit the row and never clip a symbol, at the default text size and at twice it', () => {
        for (const room of [280, 345, 361, 600]) {
            for (const fontScale of [1, 1.3, 2, 3.1]) {
                const fontSize = 22 * fontScale;
                for (const groups of [SIGN_IN_CODE_GROUPS, [3, 3]]) {
                    const m = codeBoxMetrics(room, groups, fontSize);
                    const count = codeLength(groups);
                    const row = count * m.width + (groups.length - 1) * (m.separator + 2 * m.gap);
                    expect(row, `${room} pt at ${fontScale}`).toBeLessThanOrEqual(room);
                    expect(m.width).toBeLessThanOrEqual(BOX_MAX_WIDTH);
                    expect(m.fontSize).toBeLessThanOrEqual(fontSize);
                    // The widest capital is about 0.7 of its size wide; the box keeps room for it.
                    expect(m.fontSize * 0.75).toBeLessThanOrEqual(m.width - 2);
                    expect(m.height).toBeGreaterThanOrEqual(Math.max(BOX_MIN_HEIGHT, m.fontSize * 1.5));
                }
            }
        }
        // At twice the text size the symbols grow past the default's, as far as the box allows.
        const plain = codeBoxMetrics(345, SIGN_IN_CODE_GROUPS, 22);
        const large = codeBoxMetrics(345, SIGN_IN_CODE_GROUPS, 44);
        expect(large.fontSize).toBeGreaterThan(plain.fontSize - 0.01);
        expect(large.height).toBeGreaterThanOrEqual(plain.height);
    });
});

describe('signing in on the last symbol or a paste, once', () => {
    /** The screen's `changeCode`: the field's cleaned text, and the codes it sent. */
    function field() {
        let text = '';
        const sent: string[] = [];
        return {
            change(raw: string) {
                const next = cleanCode(raw, 'letters');
                const whole = codeToSubmit(text, next);
                text = next;
                if (whole !== null) {
                    sent.push(whole);
                }
            },
            clear() {
                text = '';
            },
            get text() {
                return text;
            },
            sent,
        };
    }

    it('sends once as the last symbol is typed', () => {
        const typing = field();
        for (const symbol of 'abcdefgh') {
            typing.change(typing.text + symbol);
        }
        expect(typing.sent).toEqual(['ABCDEFGH']);
        // The system's autofill or a second paste of the same code doesn't send it again.
        typing.change('ABCD-EFGH');
        typing.change('abcd efgh');
        expect(typing.sent).toEqual(['ABCDEFGH']);
    });

    it('sends once on a paste with its dash or spaces, and again after a wrong code clears the boxes', () => {
        const pasting = field();
        pasting.change('abcd-efgh');
        expect(pasting.sent).toEqual(['ABCDEFGH']);
        pasting.clear();
        expect(shown(pasting.text, SIGN_IN_CODE_GROUPS)).toEqual(['····', '····']);
        pasting.change(' ABCD EFGJ ');
        expect(pasting.sent).toEqual(['ABCDEFGH', 'ABCDEFGJ']);
    });

    it('sends nothing for part of a code, a symbol codes never use or one too many', () => {
        const partial = field();
        partial.change('ABCD-EFG');
        partial.change('ABCD-EFG0');
        expect(partial.sent).toEqual([]);
        const long = field();
        long.change('ABCD-EFGHJ');
        expect(long.sent).toEqual([]);
        expect(en(readCodeField(long.text).hint)).toBe('A code has 8 letters and digits.');
    });
});

describe('the sign-in code screen', () => {
    const screen = src('screens/sign-in-code.tsx');
    const boxes = src('ui/code-boxes.tsx');

    it('draws the code as boxes over one hidden field, with no Sign in button', () => {
        expect(screen).toMatch(/<CodeBoxes\b[\s\S]*?groups=\{SIGN_IN_CODE_GROUPS\}[\s\S]*?symbols="letters"/);
        expect(screen).not.toMatch(/label="Sign in"/);
        expect(screen).not.toMatch(/<Field\b[^>]*label="Code"/);
        expect(boxes.match(/<TextInput\b/g)).toHaveLength(1);
    });

    it('keeps the keyboard up while a code goes and after a wrong one, letting keys go meanwhile', () => {
        expect(screen).toMatch(/<CodeBoxes\b[\s\S]*?busy=\{busy\}/);
        expect(screen).not.toMatch(/<CodeBoxes\b[^>]*editable=\{!busy\}/);
        expect(screen).toMatch(/const changeCode = \(text: string\) => \{[\s\S]*?if \(busy\) \{\s*return;/);
    });

    it('says a wrong code under the boxes, where the keyboard that stays up doesn’t cover it', () => {
        expect(screen).toMatch(/setWrongLine\(codeWrongLine\(wrong \+ 1\)\)/);
        expect(screen).toContain('const fieldError = field.hint ?? wrongLine;');
        expect(screen).toContain('error={fieldError === null ? undefined : say(fieldError)}');
        // The next key takes it away.
        expect(screen).toMatch(/if \(text !== ''\) \{\s*setWrongLine\(null\);/);
    });

    it('keeps the system’s one-time-code autofill and one accessible field', () => {
        expect(boxes).toContain('textContentType="oneTimeCode"');
        expect(boxes).toContain("autoComplete={Platform.OS === 'android' ? 'sms-otp' : 'one-time-code'}");
        expect(boxes).toContain('accessibilityLabel={label}');
        expect(boxes).toContain('importantForAccessibility="no-hide-descendants"');
        expect(boxes).toContain('accessibilityElementsHidden');
        // On iOS the caret stays after the code and its text is the row's height, so the keyboard
        // never covers the boxes; on Android the text is 1 pt, out of the keyboard's way.
        expect(boxes).toContain("os === 'ios'");
        expect(boxes).toContain('selection: { start: length, end: length }');
        expect(boxes).toContain('fontSize: Math.round(height * 0.6)');
        expect(boxes).toContain('fontSize: 1');
    });
});
