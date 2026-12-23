import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { InAppNotice } from '@socio/shared/notifications';

import { appCover } from '../../src/shell/cover-state';

// An in-app notice behind the app lock (screens/notice-banner.tsx), through its
// real announcement path (use-announcement.ts, then ui/announce.ts): while the
// lock covers, no card shows and nothing is said; once unlocked the card shows
// and says the notice, and one that comes while locked again waits too.
// React Native's views and the app's primitives are host elements; VoiceOver's
// announcements are recorded.

const native = vi.hoisted(() => ({ said: [] as string[] }));

vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        View: host('View'),
        Pressable: host('Pressable'),
        Platform: { OS: 'ios' },
        AccessibilityInfo: {
            announceForAccessibility: (text: string) => native.said.push(text),
            announceForAccessibilityWithOptions: (text: string) => native.said.push(text),
            // VoiceOver on: the card stays until dismissed.
            isScreenReaderEnabled: async () => true,
        },
    };
});

vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));

vi.mock('../../src/ui', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        Button: host('Button'),
        GlassSurface: host('GlassSurface'),
        AppSymbol: host('AppSymbol'),
        Text: host('Text'),
    };
});

vi.mock('../../src/navigation/presence-path', () => ({
    screenPath: { get: () => '/', subscribe: () => () => {} },
}));

const scope = vi.hoisted(() => {
    let showing: InAppNotice | null = null;
    const listeners = new Set<() => void>();
    return {
        show(next: InAppNotice | null) {
            showing = next;
            for (const listener of [...listeners]) {
                listener();
            }
        },
        value: {
            presence: { screen: () => {}, touch: () => {} },
            notices: {
                current: () => showing,
                subscribe: (listener: () => void) => {
                    listeners.add(listener);
                    return () => listeners.delete(listener);
                },
                dismiss: () => {},
            },
        },
    };
});

vi.mock('../../src/live', () => ({
    useHasWorkspaceScope: () => true,
    useWorkspaceScope: () => scope.value,
}));

const { PresenceLayer } = await import('../../src/screens/notice-banner');

const notice = (id: string, title: string, body: string) =>
    ({ id, title, body, link: '/', createdAt: 1 }) as unknown as InAppNotice;
const cards = (renderer: ReactTestRenderer) =>
    renderer.root.findAll((node) => node.props.testID === 'in-app-notice-card' && typeof node.type === 'string');
const app = () => h(PresenceLayer, { open: () => {}, children: h('View', { testID: 'workspace' }) });

describe('an in-app notice behind the app lock', () => {
    let renderer: ReactTestRenderer | undefined;

    beforeEach(() => {
        native.said.length = 0;
        appCover.set(false);
        scope.show(null);
    });

    afterEach(async () => {
        await act(async () => renderer?.unmount());
        renderer = undefined;
        appCover.set(false);
    });

    it('is neither shown nor said while locked, and is both once unlocked', async () => {
        appCover.set(true);
        await act(async () => {
            renderer = create(app());
        });
        await act(async () => scope.show(notice('n1', 'Ada mentioned you', 'The launch plan is ready')));
        expect(cards(renderer!)).toHaveLength(0);
        expect(native.said).toEqual([]);

        await act(async () => appCover.set(false));
        expect(cards(renderer!)).toHaveLength(1);
        expect(native.said).toEqual(['Ada mentioned you. The launch plan is ready']);
    });

    it('says a new notice after the unlock, and waits again while locked', async () => {
        await act(async () => {
            renderer = create(app());
        });
        await act(async () => scope.show(notice('n1', 'Report ready', '')));
        expect(native.said).toEqual(['Report ready']);

        await act(async () => appCover.set(true));
        await act(async () => scope.show(notice('n2', 'Bob replied', 'See you at 3')));
        expect(cards(renderer!)).toHaveLength(0);
        expect(native.said).toEqual(['Report ready']);

        await act(async () => appCover.set(false));
        expect(native.said).toEqual(['Report ready', 'Bob replied. See you at 3']);
    });
});
