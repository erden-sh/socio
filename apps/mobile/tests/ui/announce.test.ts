import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { appCover, createCoverState } from '../../src/shell/cover-state';

// Every screen reader announcement goes through src/ui/announce.ts, which says
// nothing while the app lock covers the app (announcements are global: the
// cover hiding the screens from VoiceOver doesn't stop one a screen behind it
// makes). A direct AccessibilityInfo announcement anywhere else in src/ fails here.

const native = vi.hoisted(() => ({
    os: 'ios' as 'ios' | 'android',
    said: [] as Array<[string, string]>,
}));

vi.mock('react-native', () => ({
    Platform: {
        get OS() {
            return native.os;
        },
    },
    AccessibilityInfo: {
        announceForAccessibility: (text: string) => native.said.push(['plain', text]),
        announceForAccessibilityWithOptions: (text: string) => native.said.push(['queued', text]),
    },
}));

const { announce } = await import('../../src/ui/announce');

const SRC = join(import.meta.dirname, '../../src');
const WRAPPER = 'ui/announce.ts';

function scripts(directory: string): string[] {
    return readdirSync(directory).flatMap((name) => {
        const path = join(directory, name);
        if (statSync(path).isDirectory()) {
            return scripts(path);
        }
        return /\.tsx?$/.test(name) ? [path] : [];
    });
}

describe('screen reader announcements', () => {
    beforeEach(() => {
        native.os = 'ios';
        native.said.length = 0;
        appCover.set(false);
    });

    it('go only through ui/announce.ts: no direct AccessibilityInfo announcement elsewhere in src/', () => {
        const offenders = scripts(SRC)
            .map((path) => relative(SRC, path))
            .filter((file) => file !== WRAPPER)
            .filter((file) => /announceForAccessibility/.test(readFileSync(join(SRC, file), 'utf8')));
        expect(offenders).toEqual([]);
        expect(readFileSync(join(SRC, WRAPPER), 'utf8')).toContain('appCover.covered()');
    });

    it('are said while the app is open, queued behind VoiceOver on iOS when asked', () => {
        expect(announce('Saved')).toBe(true);
        expect(announce('Approved', { queue: true })).toBe(true);
        native.os = 'android';
        expect(announce('Sent', { queue: true })).toBe(true);
        expect(native.said).toEqual([
            ['plain', 'Saved'],
            ['queued', 'Approved'],
            ['plain', 'Sent'],
        ]);
    });

    it('are dropped while the app lock covers, and not said later', () => {
        appCover.set(true);
        expect(announce('Ada: the launch plan is ready')).toBe(false);
        expect(native.said).toEqual([]);
        appCover.set(false);
        expect(native.said).toEqual([]);
        expect(announce('Saved')).toBe(true);
        expect(native.said).toEqual([['plain', 'Saved']]);
    });

    it('say the cover’s own words while it covers (`cover`)', () => {
        appCover.set(true);
        expect(announce('Remove Acme?', { cover: true })).toBe(true);
        expect(native.said).toEqual([['plain', 'Remove Acme?']]);
        appCover.set(false);
    });
});

describe('the cover state', () => {
    it('tells its listeners only of a change', () => {
        const cover = createCoverState();
        const heard: boolean[] = [];
        const stop = cover.subscribe(() => heard.push(cover.covered()));
        cover.set(false);
        cover.set(true);
        cover.set(true);
        cover.set(false);
        stop();
        cover.set(true);
        expect(heard).toEqual([true, false]);
    });
});
