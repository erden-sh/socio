import { createElement as h, type ReactNode, useSyncExternalStore } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSignOutQueue, type SignOutStatus } from '../../src/data/sign-out-queue';

// The signing-out screen (src/screens/signing-out.tsx) over the real sign-out queue, drawn in place of
// the app as src/app.tsx draws it: with two failed sign-outs, the screen stays up until both are
// done, and its Try again runs the workspace it shows, then the next.

vi.mock('react-native', () => ({
    ActivityIndicator: (props: Record<string, unknown>): ReactNode => h('ActivityIndicator', props),
}));

vi.mock('../../src/ui', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return { Banner: host('Banner'), Button: host('Button'), Screen: host('Screen'), Text: host('Text') };
});

const fail = new Set<string>();
const ran: string[] = [];
let status: SignOutStatus = { kind: 'idle' };
const listeners = new Set<() => void>();
const queue = createSignOutQueue(
    async (id) => {
        ran.push(id);
        if (fail.has(id)) {
            throw new Error(`no ${id}`);
        }
    },
    (next) => {
        status = next;
        for (const listener of [...listeners]) {
            listener();
        }
    },
);
vi.mock('../../src/platform/sign-out', () => ({ signOut: (id: string) => queue.signOut(id) }));

const { SigningOut } = await import('../../src/screens/signing-out');

/** src/app.tsx's choice: the signing-out screen while the status isn't idle, else the app. */
function AppRoot() {
    const shown = useSyncExternalStore(
        (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        () => status,
    );
    return shown.kind === 'idle' ? h('App', { testID: 'app' }) : h(SigningOut, { status: shown });
}

const rendered: ReactTestRenderer[] = [];
afterEach(() => {
    for (const renderer of rendered.splice(0)) {
        act(() => renderer.unmount());
    }
});

describe('the signing-out screen, over the queue', () => {
    it('stays up for A after B is done, and retries the one it shows', async () => {
        let renderer!: ReactTestRenderer;
        await act(async () => {
            renderer = create(h(AppRoot));
        });
        rendered.push(renderer);
        const has = (id: string) => renderer.root.findAll((node) => node.props.testID === id).length > 0;
        const tryAgain = () => renderer.root.find((node) => node.props.testID === 'sign-out-try-again');

        fail.add('a');
        fail.add('b');
        await act(async () => {
            await Promise.all([queue.signOut('a'), queue.signOut('b')]);
        });
        expect(has('sign-out-failed-screen')).toBe(true);

        // B is done another way (Remove from this device): A's copy is still on the phone.
        fail.delete('b');
        await act(async () => {
            await queue.signOut('b');
        });
        expect(has('sign-out-failed-screen')).toBe(true);
        expect(has('app')).toBe(false);

        // Try again runs A, the one shown; then nothing is left and the app shows.
        fail.delete('a');
        ran.length = 0;
        await act(async () => {
            (tryAgain().props.onPress as () => void)();
        });
        await act(async () => {});
        expect(ran).toEqual(['a']);
        expect(has('app')).toBe(true);
    });
});
