import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { keyboardOffsetInWindow } from '../../src/ui/keyboard-scroll';

// keyboard-controller's KeyboardAvoidingView with `automaticOffset` reads its place in the window once,
// at its first layout. File an issue and New room are ready on their first frame, which lays out before
// Android attaches the page sheet: the place read 0 for the sheet's own bar (the status bar's 63 px and
// 64 dp, 231 px at 420 dpi), so the lift came up that much short and the form ended 231 px under the
// keyboard (its end at 1811 px, the keyboard's top at 1580). Every screen that lifts itself now goes
// through KeyboardAvoidingScreen, which reads the place again as each keyboard comes. No React Native
// renderer under Node, so the .tsx files are read as text.

const src = join(import.meta.dirname, '../../src');
const read = (file: string) => readFileSync(join(src, file), 'utf8');

/** Every .ts and .tsx file under `src/`, relative to it. */
function sources(dir = ''): string[] {
    return readdirSync(join(src, dir), { withFileTypes: true }).flatMap((entry) => {
        const path = dir === '' ? entry.name : `${dir}/${entry.name}`;
        if (entry.isDirectory()) {
            return sources(path);
        }
        return /\.tsx?$/.test(entry.name) ? [path] : [];
    });
}

/**
 * How far keyboard-controller's KeyboardAvoidingView (`behavior="padding"`) lifts its content: the part
 * of the view below the keyboard's top, where the view is `y` (its layout top plus the offset) and the
 * keyboard's top is the window's height less its own and the offset given.
 */
function lift(view: { y: number; height: number }, windowHeight: number, keyboard: number, offset: number): number {
    return Math.max(view.y + view.height - (windowHeight - keyboard - offset), 0);
}

/** A 1080 × 2400 Pixel at 420 dpi, in dp. */
const DP = 2.625;
const WINDOW = 2400 / DP;
/** Gboard with its suggestion strip, from 1580 px down. */
const KEYBOARD = (2400 - 1580) / DP;
/** A page sheet's own bar on Android: the status bar (63 px) and the bar's 64 dp. */
const SHEET_BAR = 63 / DP + 64;

describe('screens that lift themselves for the keyboard', () => {
    it('lift a page sheet’s form to the keyboard’s top from where it is, not from where its first layout found it', () => {
        const form = { y: 0, height: WINDOW - SHEET_BAR };
        // Its layout top in its parent is 0: the sheet's bar sits above it in the sheet's own View.
        const early = lift(form, WINDOW, KEYBOARD, keyboardOffsetInWindow(0, 0));
        const placed = lift(form, WINDOW, KEYBOARD, keyboardOffsetInWindow(SHEET_BAR, 0));
        expect(placed).toBeCloseTo(KEYBOARD, 6);
        // Read too early, the form's end sat 231 px under the keyboard.
        expect((placed - early) * DP).toBeCloseTo(231, 6);
        // A screen with no bar above it (New chat) is where its first layout found it either way.
        expect(keyboardOffsetInWindow(0, 0)).toBe(0);
    });

    it('keeps the page editor’s toolbar above the keyboard on top of its place', () => {
        const toolbar = 45;
        const body = { y: 0, height: WINDOW - 80 };
        expect(lift(body, WINDOW, KEYBOARD, keyboardOffsetInWindow(80, 0) + toolbar)).toBeCloseTo(
            KEYBOARD + toolbar,
            6,
        );
        const editor = read('screens/page-editor.tsx');
        expect(editor).toContain('<KeyboardAvoidingScreen extraOffset={source ? 0 : toolbarHeight}>');
        expect(read('ui/keyboard-avoiding.tsx')).toContain('keyboardVerticalOffset={offset + extraOffset}');
    });

    it('all go through KeyboardAvoidingScreen: none reads its place once with automaticOffset', () => {
        const files = sources();
        const own = 'ui/keyboard-avoiding.tsx';
        // Neither keyboard-controller's view nor React Native's, drawn or imported, outside the wrapper.
        const drawn = /<KeyboardAvoidingView\b|import \{[^}]*\bKeyboardAvoidingView\b[^}]*\} from 'react-native/;
        expect(files.filter((file) => file !== own && drawn.test(read(file)))).toEqual([]);
        expect(files.filter((file) => read(file).includes('automaticOffset') && file !== own)).toEqual([]);
        expect(files.filter((file) => read(file).includes('<KeyboardAvoidingScreen')).sort()).toEqual([
            'screens/file-issue.tsx',
            'screens/first-run.tsx',
            'screens/issue.tsx',
            'screens/new-room.tsx',
            'screens/new-space.tsx',
            'screens/page-editor.tsx',
        ]);
    });
});
