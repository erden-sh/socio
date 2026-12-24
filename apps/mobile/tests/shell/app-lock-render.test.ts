import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppLockSettings, AppLockState } from '../../src/shell/app-lock';
import { NO_APP_LOCK } from '../../src/shell/app-lock';

// The app lock rendered: its cover over the app (nothing underneath reachable,
// as Update Socio's), the lock screen (the mascot, its heading, Unlock, one ask
// as it appears and again per lock), the unmet screen's Remove, and Settings'
// row (the method's words, on and fixed while required, asking before it turns
// on). React Native's views and the app's primitives are host elements with
// their props as given; the platform's app lock is a fake.

const native = vi.hoisted(() => ({ os: 'ios' as 'ios' | 'android', alert: vi.fn() }));

vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        View: host('View'),
        Pressable: host('Pressable'),
        Switch: host('Switch'),
        Platform: {
            get OS() {
                return native.os;
            },
        },
        StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: { position: 'absolute' } },
        Keyboard: { dismiss: () => {} },
        // The cover never opens a system alert (socio-179): the unmet screen's Remove asks within it.
        Alert: { alert: native.alert },
        BackHandler: { addEventListener: () => ({ remove: () => {} }) },
    };
});

vi.mock('react-native-screens', () => ({
    FullWindowOverlay: (props: { children: ReactNode }) => h('FullWindowOverlay', props),
}));

vi.mock('../../assets/icon-512.png', () => ({ default: 'mascot.png' }));

vi.mock('../../src/ui', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return { Button: host('Button'), Screen: host('Screen'), SquircleImage: host('SquircleImage'), Text: host('Text') };
});

vi.mock('../../src/i18n/use-t', async () => {
    const { en: english } = await import('../helpers/words');
    return { useSay: () => (line: Parameters<typeof english>[0]) => english(line) };
});

vi.mock('../../src/theme/scheme', () => ({ useScheme: () => 'light' }));
vi.mock('../../src/theme/theme', () => ({ colorsOf: () => ({ input: '#ccc', primary: '#00f' }) }));
vi.mock('../../src/screens/shell-parts', () => ({
    Section: (props: { title: string; footer?: string; testID?: string; children: ReactNode }) => h('Section', props),
}));

// The real Remove from this device (screens/remove-workspace.ts) over a fake sign-out.
const removed: string[] = [];
const announced: Array<[string, unknown]> = [];
vi.mock('../../src/platform/sign-out', () => ({
    unsentItems: async () => 2,
    signOut: async (id: string) => {
        removed.push(id);
    },
}));
vi.mock('../../src/ui/announce', () => ({
    announce: (text: string, options?: unknown) => {
        announced.push([text, options]);
        return true;
    },
}));

const fake = vi.hoisted(() => ({
    state: { kind: 'open' } as AppLockState,
    settings: null as AppLockSettings | null,
    appeared: [] as string[],
    unlocks: [] as string[],
    refreshes: 0,
    choices: [] as Array<[boolean, string]>,
    keep: true,
}));

vi.mock('../../src/platform/app-lock', () => ({
    get APP_LOCK_OS() {
        return native.os;
    },
    appLock: {
        appeared: (prompt: string) => fake.appeared.push(prompt),
        unlock: async (prompt: string) => {
            fake.unlocks.push(prompt);
        },
        refresh: async () => {
            fake.refreshes += 1;
        },
    },
    useAppLockState: () => fake.state,
    useAppLockSettings: () => fake.settings,
    chooseAppLock: async (on: boolean, prompt: string) => {
        fake.choices.push([on, prompt]);
        return fake.keep;
    },
}));

const { AppLockLayer } = await import('../../src/screens/app-lock');
const { AppLockSection } = await import('../../src/screens/app-lock-setting');

const hosts = (renderer: ReactTestRenderer, testID: string) =>
    renderer.root.findAll((node) => typeof node.type === 'string' && node.props.testID === testID);
const byId = (renderer: ReactTestRenderer, testID: string) => {
    const [only, ...more] = hosts(renderer, testID);
    if (only === undefined || more.length > 0) {
        throw new Error(`expected one ${testID}`);
    }
    return only;
};
const has = (renderer: ReactTestRenderer, testID: string) => hosts(renderer, testID).length > 0;
const texts = (renderer: ReactTestRenderer) =>
    renderer.root
        .findAll((node) => (node.type as unknown) === 'Text')
        .map((node) => node.props.children)
        .filter((child) => typeof child === 'string');

const app = (launched = true) => h(AppLockLayer, { launched, children: h('View', { testID: 'workspace' }) });

describe('the app lock’s cover', () => {
    let renderer: ReactTestRenderer | undefined;

    beforeEach(() => {
        native.os = 'ios';
        fake.state = { kind: 'open' };
        fake.appeared.length = 0;
        fake.unlocks.length = 0;
        fake.refreshes = 0;
        removed.length = 0;
        announced.length = 0;
        native.alert.mockClear();
    });

    afterEach(async () => {
        await act(async () => renderer?.unmount());
        renderer = undefined;
    });

    it('covers nothing while open', async () => {
        await act(async () => {
            renderer = create(app());
        });
        expect(has(renderer!, 'app-lock-cover')).toBe(false);
        expect(byId(renderer!, 'app-lock-underneath').props.importantForAccessibility).toBe('auto');
    });

    it('covers nothing while the launch hasn’t succeeded, so its failure screen keeps Try again in reach', async () => {
        fake.state = { kind: 'locked', episode: 1, asking: false, failed: false };
        await act(async () => {
            renderer = create(app(false));
        });
        expect(has(renderer!, 'app-lock-cover')).toBe(false);
        expect(has(renderer!, 'workspace')).toBe(true);
        expect(byId(renderer!, 'app-lock-underneath').props.importantForAccessibility).toBe('auto');
        expect(fake.appeared).toEqual([]);
        // Once launched, the same state covers.
        await act(async () => renderer!.update(app(true)));
        expect(has(renderer!, 'app-lock-cover')).toBe(true);
        expect(has(renderer!, 'workspace')).toBe(true);
    });

    it('shows the lock screen over everything, nothing underneath reachable, and asks once as it appears', async () => {
        fake.state = { kind: 'locked', episode: 1, asking: false, failed: false };
        await act(async () => {
            renderer = create(app());
        });
        const underneath = byId(renderer!, 'app-lock-underneath');
        expect(underneath.props.style).toContainEqual({ pointerEvents: 'none' });
        expect(underneath.props.importantForAccessibility).toBe('no-hide-descendants');
        expect(underneath.props.accessibilityElementsHidden).toBe(true);
        expect(byId(renderer!, 'app-lock-cover').props.accessibilityViewIsModal).toBe(true);
        // In a full-window overlay on iOS, above native sheets.
        expect(renderer!.root.findAllByType('FullWindowOverlay' as never)).toHaveLength(1);
        expect(has(renderer!, 'app-lock-screen')).toBe(true);
        expect(byId(renderer!, 'app-lock-mascot').props.source).toBe('mascot.png');
        expect(texts(renderer!)).toEqual(['Socio is locked']);
        expect(fake.appeared).toEqual(['Unlock Socio']);
        const unlock = byId(renderer!, 'app-lock-unlock');
        expect(unlock.props.label).toBe('Unlock');
        await act(async () => unlock.props.onPress());
        expect(fake.unlocks).toEqual(['Unlock Socio']);
    });

    it('says a cancel or failure and stays, shows the prompt busy, and asks again for a new lock', async () => {
        fake.state = { kind: 'locked', episode: 1, asking: true, failed: false };
        await act(async () => {
            renderer = create(app());
        });
        expect(byId(renderer!, 'app-lock-unlock').props.busy).toBe(true);
        fake.state = { kind: 'locked', episode: 1, asking: false, failed: true };
        await act(async () => renderer!.update(app()));
        expect(texts(renderer!)).toContain('Still locked. Tap Unlock to try again.');
        expect(fake.appeared).toHaveLength(1);
        fake.state = { kind: 'locked', episode: 2, asking: false, failed: false };
        await act(async () => renderer!.update(app()));
        expect(fake.appeared).toHaveLength(2);
    });

    it('shows only the mascot while covered in the background', async () => {
        fake.state = { kind: 'covered' };
        await act(async () => {
            renderer = create(app());
        });
        expect(has(renderer!, 'app-lock-covered')).toBe(true);
        expect(has(renderer!, 'app-lock-unlock')).toBe(false);
        expect(fake.appeared).toEqual([]);
    });

    it('on a phone with nothing to unlock with, says so and offers Check again and each workspace’s Remove', async () => {
        native.os = 'android';
        fake.state = { kind: 'unmet', workspaces: [{ id: 'w1', name: 'Acme' }] };
        await act(async () => {
            renderer = create(app());
        });
        // A view over the root on Android, no overlay.
        expect(renderer!.root.findAllByType('FullWindowOverlay' as never)).toHaveLength(0);
        expect(byId(renderer!, 'app-lock-unmet-body').props.children).toMatch(/^Acme requires the app lock/);
        await act(async () => byId(renderer!, 'app-lock-check-again').props.onPress());
        expect(fake.refreshes).toBe(1);
        const remove = byId(renderer!, 'app-lock-remove-w1');
        expect(remove.props.label).toBe('Remove from this device, Acme');

        // Remove asks within the cover, in the alert's words, and says the question.
        await act(async () => remove.props.onPress());
        expect(has(renderer!, 'app-lock-remove-w1')).toBe(false);
        expect(has(renderer!, 'app-lock-remove-w1-ask')).toBe(true);
        expect(texts(renderer!)).toContain('Remove Acme?');
        expect(texts(renderer!).some((text) => text.endsWith('2 unsent items will be deleted too.'))).toBe(true);
        expect(announced).toHaveLength(1);
        expect(announced[0]![0]).toMatch(/^Remove Acme\? You’ll be signed out of Acme/);
        expect(announced[0]![1]).toEqual({ cover: true });
        expect(byId(renderer!, 'app-lock-remove-w1-cancel').props.label).toBe('Cancel');

        // Cancel goes back to the button and removes nothing.
        await act(async () => byId(renderer!, 'app-lock-remove-w1-cancel').props.onPress());
        expect(has(renderer!, 'app-lock-remove-w1-ask')).toBe(false);
        expect(has(renderer!, 'app-lock-remove-w1')).toBe(true);
        expect(removed).toEqual([]);
        expect(fake.refreshes).toBe(1);

        // Remove, then the destructive Remove: signed out, and the lock read again.
        await act(async () => byId(renderer!, 'app-lock-remove-w1').props.onPress());
        const confirm = byId(renderer!, 'app-lock-remove-w1-confirm');
        expect(confirm.props.variant).toBe('destructive');
        await act(async () => confirm.props.onPress());
        expect(removed).toEqual(['w1']);
        expect(fake.refreshes).toBe(2);
        expect(has(renderer!, 'app-lock-remove-w1')).toBe(true);
        expect(native.alert).not.toHaveBeenCalled();
    });
});

describe('Settings’ app lock row', () => {
    let renderer: ReactTestRenderer | undefined;

    beforeEach(() => {
        native.os = 'ios';
        fake.choices.length = 0;
        fake.keep = true;
    });

    afterEach(async () => {
        await act(async () => renderer?.unmount());
        renderer = undefined;
    });

    const render = async (settings: AppLockSettings) => {
        fake.settings = settings;
        await act(async () => {
            renderer = create(h(AppLockSection));
        });
        return renderer!;
    };

    it('says the phone’s method, and asks before turning on', async () => {
        const shown = await render({ ...NO_APP_LOCK, method: 'face-id' });
        const row = byId(shown, 'settings-app-lock');
        expect(row.props.accessibilityLabel).toBe('Lock Socio with Face ID');
        expect(row.props.accessibilityState).toEqual({ checked: false, disabled: false });
        expect(byId(shown, 'settings-app-lock-section').props.title).toBe('App lock');
        await act(async () => row.props.onPress());
        expect(fake.choices).toEqual([[true, 'Unlock Socio']]);
    });

    it('shows a required lock on and fixed, naming the workspace', async () => {
        const shown = await render({ required: [{ id: 'w1', name: 'Acme' }], chosen: false, method: 'fingerprint' });
        const row = byId(shown, 'settings-app-lock');
        expect(row.props.accessibilityState).toEqual({ checked: true, disabled: true });
        expect(byId(shown, 'settings-app-lock-switch').props.value).toBe(true);
        expect(byId(shown, 'settings-app-lock-section').props.footer).toBe(
            'Required by Acme, so it can’t be turned off here.',
        );
        await act(async () => row.props.onPress());
        expect(fake.choices).toEqual([]);
    });

    it('is off and fixed with nothing to unlock with, saying what to set up', async () => {
        native.os = 'android';
        const shown = await render(NO_APP_LOCK);
        expect(byId(shown, 'settings-app-lock').props.accessibilityState).toEqual({ checked: false, disabled: true });
        expect(byId(shown, 'settings-app-lock-section').props.footer).toBe(
            'Set a screen lock on this phone to use the app lock.',
        );
    });
});
