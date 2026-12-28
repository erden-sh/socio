import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createScreenTopTracker, isShownRoute } from '../../src/ui/screen-top';

// Every Factory app screen opens at its top (owner, build 6023): where a Screen's scroll view started, and which
// page of a tab goes back there as the tab is chosen again. No React Native renderer under Node, so the wiring is
// read as text.

const src = (path: string) => readFileSync(join(__dirname, '../../src', path), 'utf8');

describe('the top a Screen opens at', () => {
    it('is the lowest offset before the first drag on iOS, where UIKit insets it by the bar', () => {
        const top = createScreenTopTracker('ios');
        expect(top.top()).toBeNull();
        // A new scroll view starts at 0, then UIKit moves it to its top under the bar.
        top.scrolled(0);
        top.scrolled(-150);
        expect(top.top()).toBe(-150);
        // A large title's own settling stays at or above the top.
        top.scrolled(-104);
        expect(top.top()).toBe(-150);
    });

    it('never takes a pull to refresh or a bounce, which only come after a drag', () => {
        const top = createScreenTopTracker('ios');
        top.scrolled(-150);
        top.dragged();
        top.scrolled(-260);
        top.scrolled(400);
        expect(top.top()).toBe(-150);
    });

    it('stays unknown when nothing scrolled before the first drag, so nothing moves', () => {
        const top = createScreenTopTracker('ios');
        top.dragged();
        top.scrolled(-150);
        expect(top.top()).toBeNull();
    });

    it('is 0 on Android, where the bar sits above the page', () => {
        const top = createScreenTopTracker('android');
        expect(top.top()).toBe(0);
        top.scrolled(-20);
        expect(top.top()).toBe(0);
    });

    it('ignores an offset that is not a number', () => {
        const top = createScreenTopTracker('ios');
        top.scrolled(Number.NaN);
        expect(top.top()).toBeNull();
    });
});

describe('the page a tab opens at its top', () => {
    const stack = { index: 1, routes: [{ key: 'root' }, { key: 'machine' }] };

    it('is the one its stack shows, never a page under it', () => {
        expect(isShownRoute(stack, 'machine')).toBe(true);
        expect(isShownRoute(stack, 'root')).toBe(false);
    });

    it('is none outside a navigator', () => {
        expect(isShownRoute(undefined, 'root')).toBe(false);
        expect(isShownRoute(stack, undefined)).toBe(false);
    });

    it('is asked for by the Factory app’s tab stacks only', () => {
        expect(src('factory/tabs-navigator.tsx')).toMatch(/<OpensAtTop value>\s*<ScreenBoundary/);
        expect(src('navigation/tab-stack.tsx')).not.toContain('OpensAtTop');
    });

    it('is reached past React Native’s clamp, from the scroll events before the first drag', () => {
        const screen = src('ui/screen.tsx');
        expect(screen).toContain('scrollToOverflowEnabled: true');
        expect(screen).toContain('tracker.scrolled(event.nativeEvent.contentOffset.y)');
        expect(screen).toContain('tracker.dragged()');
        expect(screen).toMatch(/scrollTo\(\{ x: 0, y, animated: false \}\)/);
    });
});
