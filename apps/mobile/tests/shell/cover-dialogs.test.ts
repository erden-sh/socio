import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { appCover, createCoverState } from '../../src/shell/cover-state';

// Dialogs and the app lock's cover (socio-179). On Android a dialog is a window above the
// activity, and so above the cover: the text prompt's React Native Modal is hidden while the lock
// covers and comes back with its text, without a cancel; every DialogFragment (Alert, the date
// picker) is dismissed through socio-device each time the cover closes, on Android only. React
// Native's views are host elements, its Modal rendering its children only while visible, as
// Modal.js does; socio-device is a fake.

const native = vi.hoisted(() => ({ os: 'android' as 'ios' | 'android', dismissed: 0, fail: false }));

vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        View: host('View'),
        Pressable: host('Pressable'),
        TextInput: host('TextInput'),
        // React Native's Modal renders nothing of its children while not visible (Modal.js).
        Modal: (props: { visible?: boolean; children?: ReactNode }) =>
            h('Modal', props, props.visible === false ? null : props.children),
        Platform: {
            get OS() {
                return native.os;
            },
        },
        Alert: { alert: vi.fn(), prompt: vi.fn() },
        ActionSheetIOS: { showActionSheetWithOptions: vi.fn() },
        AccessibilityInfo: { announceForAccessibility: vi.fn() },
        useWindowDimensions: () => ({ width: 400, height: 800, fontScale: 1, scale: 2 }),
    };
});

vi.mock('@react-native-menu/menu', () => ({ MenuView: (props: { children: ReactNode }) => h('MenuView', props) }));
vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock('../../src/i18n/use-t', async () => {
    const { en: english } = await import('../helpers/words');
    return { useSay: () => (line: Parameters<typeof english>[0]) => english(line) };
});
vi.mock('../../src/theme/scheme', () => ({
    useScheme: () => 'light',
    useColors: () => new Proxy({}, { get: () => '#000' }),
}));
vi.mock('../../src/ui', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        Button: host('Button'),
        GlassSurface: host('GlassSurface'),
        Text: host('Text'),
        textMetrics: () => ({}),
    };
});
vi.mock('../../src/ui/announce', () => ({ announce: vi.fn() }));

vi.mock('../../modules/socio-device', () => ({
    dismissDialogs: async () => {
        if (native.fail) {
            throw new Error('not in this build');
        }
        native.dismissed += 1;
        return 2;
    },
}));

const { TextPrompt } = await import('../../src/screens/action-menu');
const { dismissDialogsWhenCovered } = await import('../../src/platform/cover-dialogs');

const SRC = join(import.meta.dirname, '../../src');

function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
            return sources(path);
        }
        return /\.tsx?$/.test(entry.name) ? [path] : [];
    });
}

describe('the text prompt under the app lock (Android)', () => {
    let renderer: ReactTestRenderer | undefined;
    const cancels: number[] = [];

    beforeEach(() => {
        native.os = 'android';
        cancels.length = 0;
        appCover.set(false);
    });

    afterEach(async () => {
        await act(async () => renderer?.unmount());
        renderer = undefined;
        appCover.set(false);
    });

    const modal = () => renderer!.root.find((node) => (node.type as unknown) === 'Modal');
    const inputs = () => renderer!.root.findAll((node) => (node.type as unknown) === 'TextInput');

    it('hides its Modal while covered and brings it back with the text typed, cancelling nothing', async () => {
        const onCancel = () => cancels.push(1);
        await act(async () => {
            renderer = create(
                h(TextPrompt, {
                    title: 'Rename chat',
                    label: 'Name',
                    initial: 'Plans',
                    maxLength: 80,
                    onSave: () => undefined,
                    onCancel,
                    testID: 'rename',
                }),
            );
        });
        expect(modal().props.visible).toBe(true);
        await act(async () => (inputs()[0]!.props.onChangeText as (text: string) => void)('Secret plans'));
        expect(inputs()[0]!.props.value).toBe('Secret plans');

        await act(async () => appCover.set(true));
        expect(modal().props.visible).toBe(false);
        expect(inputs()).toHaveLength(0);
        expect(
            renderer!.root.findAll((node) => typeof node.type === 'string' && node.props.testID === 'rename'),
        ).toHaveLength(0);

        await act(async () => appCover.set(false));
        expect(modal().props.visible).toBe(true);
        expect(inputs()[0]!.props.value).toBe('Secret plans');
        // React Native calls onRequestClose only for Android's back (ReactModalHostView), never as
        // `visible` changes: it is still the prompt's Cancel, and nothing called it.
        expect(modal().props.onRequestClose).toBe(onCancel);
        expect(cancels).toEqual([]);
    });

    it('is no React Native Modal anywhere but cover-aware-modal.tsx', () => {
        const importers = sources(SRC)
            .filter((path) => {
                const source = readFileSync(path, 'utf8');
                return [...source.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*'react-native'/g)].some((match) =>
                    /(^|[\s,])Modal([\s,]|$)/.test(match[1] as string),
                );
            })
            .map((path) => relative(SRC, path));
        expect(importers).toEqual(['screens/cover-aware-modal.tsx']);
    });
});

describe('the dialog fragments as the cover closes', () => {
    beforeEach(() => {
        native.dismissed = 0;
        native.fail = false;
    });

    it('dismisses them on Android each time the cover closes, never as it opens', async () => {
        native.os = 'android';
        const cover = createCoverState();
        const unfollow = dismissDialogsWhenCovered(cover);
        cover.set(true);
        expect(native.dismissed).toBe(1);
        cover.set(false);
        expect(native.dismissed).toBe(1);
        cover.set(true);
        expect(native.dismissed).toBe(2);
        unfollow();
        cover.set(false);
        cover.set(true);
        expect(native.dismissed).toBe(2);
    });

    it('does nothing on iOS', () => {
        native.os = 'ios';
        const cover = createCoverState();
        dismissDialogsWhenCovered(cover);
        cover.set(true);
        expect(native.dismissed).toBe(0);
    });

    it('logs a build without the call and goes on', async () => {
        native.os = 'android';
        native.fail = true;
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const cover = createCoverState();
        dismissDialogsWhenCovered(cover);
        cover.set(true);
        await vi.waitFor(() =>
            expect(warn).toHaveBeenCalledWith('[app-lock] the dialogs were not dismissed', expect.any(Error)),
        );
        warn.mockRestore();
    });

    it('follows the app’s cover from the platform’s app lock', () => {
        const source = readFileSync(join(SRC, 'platform/app-lock.ts'), 'utf8');
        expect(source).toContain('dismissDialogsWhenCovered(appCover);');
    });
});
