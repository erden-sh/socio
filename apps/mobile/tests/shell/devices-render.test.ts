import { createElement as h, type ReactElement, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthedFetch, AuthedRequestInit } from '../../src/net/authed-fetch';
import type { RouteSheetContent } from '../../src/screens/route-sheet';

// My devices, rendered (src/screens/devices.tsx): the list as the server sends it, signing another
// device out (or out and erasing it) after its confirm sheet, this phone signing itself out through
// the app's own sign-out, Sign out everywhere (the revoke, then that sign-out), and Cancel changing
// nothing. React Native's views and the app's primitives are host elements with their props; the
// words are en-US's; the server is a fake authedFetch.

vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return { View: host('View'), AccessibilityInfo: { announceForAccessibility: vi.fn() } };
});

vi.mock('../../src/ui', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        Banner: host('Banner'),
        Button: host('Button'),
        RowSeparator: host('RowSeparator'),
        Screen: host('Screen'),
        Text: host('Text'),
        separatorInset: () => 0,
    };
});

vi.mock('../../src/screens/shell-parts', () => ({
    PageIntro: (props: Record<string, unknown>): ReactNode => h('PageIntro', props),
    Section: (props: Record<string, unknown>): ReactNode => h('Section', props),
}));

const sheet: { current: RouteSheetContent | null; dismiss: (() => void) | null } = { current: null, dismiss: null };
vi.mock('../../src/screens/route-sheet', () => ({
    useRouteSheet: (content: RouteSheetContent | null, onDismiss: () => void) => {
        sheet.current = content;
        sheet.dismiss = onDismiss;
    },
}));

vi.mock('../../src/navigation/native-bar', () => ({ useNativeBar: () => undefined }));

vi.mock('../../src/i18n/use-t', async () => {
    const { en } = await import('../helpers/words');
    return { useSay: () => en };
});

const signOut = vi.fn(async (_id: string) => undefined);
const unsentItems = vi.fn(async (_id: string): Promise<number | null> => 0);
type Outcome = 'signed-out' | 'refused' | 'unanswered';
const signOutEverywhere = vi.fn(async (_id: string): Promise<Outcome> => 'signed-out');
vi.mock('../../src/platform/sign-out', () => ({
    signOut: (id: string) => signOut(id),
    signOutEverywhere: (id: string) => signOutEverywhere(id),
    unsentItems: (id: string) => unsentItems(id),
}));

const server = {
    devices: [] as unknown[],
    calls: [] as { path: string; method: string }[],
    status: 200,
};
const fetch: AuthedFetch = async (path: string, init?: AuthedRequestInit) => {
    const method = init?.method ?? 'GET';
    server.calls.push({ path, method });
    if (method === 'GET') {
        return new Response(JSON.stringify({ devices: server.devices }), { status: 200 });
    }
    return new Response(JSON.stringify(server.status === 200 ? { ok: true } : { error: 'No.' }), {
        status: server.status,
    });
};
const scope = { fetch, workspace: { id: 'ws-1' } };
vi.mock('../../src/live', () => ({ useWorkspaceScope: () => scope }));

const { DevicesScreen } = await import('../../src/screens/devices');

const device = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    label: `Phone ${id}`,
    platform: 'android',
    variant: 'production',
    state: 'active',
    signInMethod: 'password',
    createdAt: '2026-10-02T12:00:00.000Z',
    lastSeenAt: '2026-12-22T11:00:00.000Z',
    current: false,
    ...over,
});

const rendered: ReactTestRenderer[] = [];
afterEach(() => {
    for (const renderer of rendered.splice(0)) {
        act(() => renderer.unmount());
    }
});
beforeEach(() => {
    server.calls = [];
    server.status = 200;
    sheet.current = null;
    signOut.mockClear();
    signOutEverywhere.mockReset();
    signOutEverywhere.mockResolvedValue('signed-out');
    unsentItems.mockClear();
    unsentItems.mockResolvedValue(0);
});

const settle = () => act(async () => {});

async function render() {
    let renderer!: ReactTestRenderer;
    await act(async () => {
        renderer = create(h(DevicesScreen));
    });
    rendered.push(renderer);
    await settle();
    const byId = (id: string) => renderer.root.find((node) => node.props.testID === id);
    const has = (id: string) => renderer.root.findAll((node) => node.props.testID === id).length > 0;
    const press = async (id: string) => {
        await act(async () => byId(id).props.onPress());
        await settle();
    };
    /** The confirm sheet's body's props (ConfirmBody's). */
    const body = () => (sheet.current!.body as ReactElement<Record<string, unknown>>).props;
    const confirm = async () => {
        await act(async () => (body().onConfirm as () => void)());
        await settle();
    };
    const cancel = async () => {
        await act(async () => (body().onCancel as () => void)());
        await settle();
    };
    const unmount = () => {
        act(() => renderer.unmount());
        rendered.splice(rendered.indexOf(renderer), 1);
    };
    return { byId, has, press, body, confirm, cancel, unmount };
}

describe('My devices, rendered', () => {
    it('lists this phone first, marked, with only Sign out; another with Sign out and erase', async () => {
        server.devices = [device('b'), device('a', { current: true, platform: 'ios' })];
        const page = await render();
        expect(page.byId('device-a-name').props.children).toBe('Phone a (this device)');
        expect(page.byId('device-b-name').props.children).toBe('Phone b');
        expect(page.byId('device-a-details').props.children).toMatch(/^iPhone or iPad · by Password · last seen/);
        expect(page.has('device-a-sign-out')).toBe(true);
        expect(page.has('device-a-erase')).toBe(false);
        expect(page.has('device-b-sign-out') && page.has('device-b-erase')).toBe(true);
        expect(server.calls).toEqual([{ path: '/api/auth/devices', method: 'GET' }]);
    });

    it('shows a signed-out device without buttons, and an empty list in the web’s words', async () => {
        // Revoked, and signed out normally: `active` with no live session (no sign-in method).
        server.devices = [
            device('c', { state: 'revoked', signInMethod: null }),
            device('d', { state: 'active', signInMethod: null }),
        ];
        const page = await render();
        for (const id of ['c', 'd']) {
            expect(page.has(`device-${id}-sign-out`), id).toBe(false);
            expect(page.has(`device-${id}-erase`), id).toBe(false);
        }
        expect(page.byId('device-d-details').props.children).toMatch(/Signed out/);
        server.devices = [];
        const empty = await render();
        expect(empty.byId('devices-empty').props.children).toBe('You haven’t signed in on the app.');
    });

    it('signs another device out only after its confirm sheet, then reads the list again', async () => {
        server.devices = [device('b')];
        const page = await render();
        await page.press('device-b-sign-out');
        expect(sheet.current?.title).toBe('Sign out Phone b?');
        expect(page.body().confirm).toBe('Sign out');
        expect(server.calls.filter((call) => call.method !== 'GET')).toEqual([]);
        await page.confirm();
        expect(sheet.current).toBeNull();
        expect(server.calls.slice(1)).toEqual([
            { path: '/api/auth/devices/b', method: 'DELETE' },
            { path: '/api/auth/devices', method: 'GET' },
        ]);
        expect(signOut).not.toHaveBeenCalled();
    });

    it('erases another device after its own sheet', async () => {
        server.devices = [device('b')];
        const page = await render();
        await page.press('device-b-erase');
        expect(sheet.current?.title).toBe('Sign out and erase Phone b?');
        await page.confirm();
        expect(server.calls[1]).toEqual({ path: '/api/auth/devices/b?erase=1', method: 'DELETE' });
    });

    it('changes nothing on Cancel or a swipe down', async () => {
        server.devices = [device('b')];
        const page = await render();
        await page.press('device-b-erase');
        await page.cancel();
        expect(sheet.current).toBeNull();
        await page.press('devices-sign-out-everywhere');
        await act(async () => sheet.dismiss?.());
        expect(sheet.current).toBeNull();
        expect(server.calls).toEqual([{ path: '/api/auth/devices', method: 'GET' }]);
        expect(signOut).not.toHaveBeenCalled();
    });

    it('says the web’s failure when the server refuses a sign-out', async () => {
        server.devices = [device('b')];
        const page = await render();
        server.status = 500;
        await page.press('device-b-sign-out');
        await page.confirm();
        expect(page.byId('devices-problem').props.children).toBe('Could not sign the device out.');
    });

    it('signs this phone out through the app’s own sign-out, with what it would lose', async () => {
        server.devices = [device('a', { current: true })];
        unsentItems.mockResolvedValue(2);
        const page = await render();
        await page.press('device-a-sign-out');
        expect(page.body().body).toMatch(/including 2 unsent items\.$/);
        await page.confirm();
        expect(signOut).toHaveBeenCalledWith('ws-1');
        // No DELETE of its own row: the normal sign-out posts the logout and wipes.
        expect(server.calls).toEqual([{ path: '/api/auth/devices', method: 'GET' }]);
    });

    it('signs out everywhere through the run that outlives the page, never on its own', async () => {
        server.devices = [device('a', { current: true })];
        const page = await render();
        await page.press('devices-sign-out-everywhere');
        expect(sheet.current?.title).toBe('Sign out everywhere?');
        expect(page.body().confirm).toBe('Sign out everywhere');
        await page.confirm();
        expect(signOutEverywhere.mock.calls).toEqual([['ws-1']]);
        // The revoke goes on the stored session (src/data/sign-out-everywhere.ts), not the scope's fetch.
        expect(server.calls).toEqual([{ path: '/api/auth/devices', method: 'GET' }]);
        expect(signOut).not.toHaveBeenCalled();
    });

    it('hands the revoke over once even when the page goes while it runs, and says nothing after', async () => {
        server.devices = [device('a', { current: true })];
        let answer!: (outcome: Outcome) => void;
        signOutEverywhere.mockImplementation(
            () =>
                new Promise<Outcome>((resolve) => {
                    answer = resolve;
                }),
        );
        const page = await render();
        await page.press('devices-sign-out-everywhere');
        const onConfirm = page.body().onConfirm as () => void;
        await page.confirm();
        // A second tap on the sheet's button while it runs does nothing more.
        await act(async () => onConfirm());
        expect(signOutEverywhere).toHaveBeenCalledTimes(1);
        page.unmount();
        await act(async () => answer('refused'));
        expect(signOutEverywhere).toHaveBeenCalledTimes(1);
        expect(signOut).not.toHaveBeenCalled();
    });

    it('keeps this phone signed in when the revoke is refused, and says so', async () => {
        server.devices = [device('a', { current: true })];
        signOutEverywhere.mockResolvedValue('refused');
        const page = await render();
        await page.press('devices-sign-out-everywhere');
        await page.confirm();
        expect(signOut).not.toHaveBeenCalled();
        expect(page.byId('devices-problem').props.children).toBe('Could not sign out everywhere.');
    });

    it('acts once on a device: a second confirm while the DELETE runs, or a late answer, does nothing', async () => {
        server.devices = [device('b')];
        const page = await render();
        await page.press('device-b-sign-out');
        const onConfirm = page.body().onConfirm as () => void;
        await act(async () => {
            onConfirm();
            onConfirm();
        });
        await settle();
        expect(server.calls.filter((call) => call.method === 'DELETE')).toEqual([
            { path: '/api/auth/devices/b', method: 'DELETE' },
        ]);
    });
});
