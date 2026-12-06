import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { MATERIAL_NAVIGATION_BAR } from '../../src/navigation/presets';
import { withTabBar } from '../../src/navigation/tab-bar-inset';
import { keyboardFooterInset, keyboardOffsetInWindow } from '../../src/ui/keyboard-scroll';

// An issue opened from the Board is a page pushed in a tab, so on Android its bottom safe area
// counts the tab bar (TabPageInsets: the window's 24 dp plus Material's 80). Its comment box padded
// 8 dp plus that inset while the KeyboardAvoidingView lifted the page by the keyboard's whole
// height, which covers the bar: with the keyboard up the box floated 112 dp (294 px at 420 dpi)
// above it. The box now sits in a KeyboardFooter, which gives the inset up as the keyboard comes,
// as New chat's pinned composer does (CB-466). No React Native renderer under Node, so the .tsx
// files are read as text.

const src = join(import.meta.dirname, '../../src');
const read = (file: string) => readFileSync(join(src, file), 'utf8');

/** A Pixel's gesture navigation inset, in dp. */
const WINDOW_BOTTOM = 24;
/** The composer's own padding under its box (chat-composer.tsx). */
const COMPOSER_PADDING = 8;

describe("an issue's comment box on the keyboard, in a tab", () => {
    it('keeps the tab bar’s room with the keyboard down and none of it with the keyboard up', () => {
        const tabPage = withTabBar(WINDOW_BOTTOM);
        expect(tabPage).toBe(WINDOW_BOTTOM + MATERIAL_NAVIGATION_BAR);
        // The gap the bug left at 420 dpi (2.625 px per dp).
        expect((COMPOSER_PADDING + tabPage) * 2.625).toBe(294);
        expect(keyboardFooterInset(tabPage, 0)).toBe(tabPage);
        expect(keyboardFooterInset(tabPage, 1)).toBe(0);
    });

    it('pads the box in a KeyboardFooter, never by the safe area itself', () => {
        const issue = read('screens/issue.tsx');
        const box = issue.slice(issue.indexOf('function CommentBox'));
        expect(box).toMatch(/<KeyboardFooter testID="issue-composer-footer">\s*<Composer/);
        expect(box.slice(0, box.indexOf('</KeyboardFooter>'))).toContain('bottomInset={false}');
        // The page still lifts by the keyboard: the footer's give-up is only right under that lift.
        expect(issue).toMatch(/<KeyboardAvoidingScreen>\s*\{\/\* Reminders/);
        expect(issue).not.toContain('automaticOffset');
    });

    it('gives the inset up with the keyboard’s progress, on the UI thread', () => {
        const footer = read('ui/keyboard-footer.tsx');
        expect(footer).toContain('const { progress } = useReanimatedKeyboardAnimation();');
        expect(footer).toMatch(/height: keyboardFooterInset\(insets\.bottom, progress\.value\)/);
        // Its own view, which Maestro's issue-keyboard.yaml finds with the keyboard down and not up.
        expect(footer).toContain('testID={testID ? `${testID}-inset` : undefined}');
    });

    // automaticOffset read the page's place once, at its first layout. An issue already in the phone's
    // copy is ready on its first frame, which lays out before Android attaches the pushed screen: the
    // place read 0 for the header's 180 px (420 dpi), the lift came up that much short, and the box,
    // which now sits right on the keyboard, stayed under it (chaos-issues-queue.yaml, a3-tour.yaml).
    it('lifts from where the page is as each keyboard comes, not where its first layout found it', () => {
        // The page's top in the window, less the top its layout gives it in its parent (the lift adds that).
        expect(keyboardOffsetInWindow(180 / 2.625, 0)).toBeCloseTo(68.57, 2);
        expect(keyboardOffsetInWindow(100, 20)).toBe(80);
        const avoiding = read('ui/keyboard-avoiding.tsx');
        expect(avoiding).toContain("KeyboardEvents.addListener('keyboardWillShow', measure)");
        expect(avoiding).toContain('KeyboardControllerNative.viewPositionInWindow(tag)');
        expect(avoiding).toContain('keyboardVerticalOffset={offset + extraOffset}');
        expect(avoiding).not.toMatch(/^\s*automaticOffset/m);
    });
});
