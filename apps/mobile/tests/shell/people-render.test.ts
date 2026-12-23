import { createElement as h, type ReactElement, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthedFetch, AuthedRequestInit } from '../../src/net/authed-fetch';
import type { RouteSheetContent } from '../../src/screens/route-sheet';

// An admin's People, rendered (src/screens/people.tsx): the list only for an admin, Invite with
// its password link, a person's actions behind the questions the web asks (and Sign out
// everywhere's, as My devices asks), Cancel sending nothing, offline sending nothing and saying
// "Needs a connection", a refusal that says they aren't an admin now hiding every control, the
// owner's account read-only, and a person's devices signed out or erased. React Native's views and
// the app's primitives are host elements with their props; the words are en-US's; the server is a
// fake authedFetch.

vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return { View: host('View'), Pressable: host('Pressable'), Share: { share: vi.fn(async () => ({})) } };
});

vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn(async () => true) }));

vi.mock('../../src/ui', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        Banner: host('Banner'),
        Button: host('Button'),
        Field: host('Field'),
        RowSeparator: host('RowSeparator'),
        Screen: host('Screen'),
        SearchField: host('SearchField'),
        SegmentedControl: host('SegmentedControl'),
        Text: host('Text'),
        separatorInset: () => 0,
    };
});

const announce = vi.fn((_text: string) => true);
vi.mock('../../src/ui/announce', () => ({ announce: (text: string) => announce(text) }));

vi.mock('../../src/screens/shell-parts', () => ({
    PageIntro: (props: Record<string, unknown>): ReactNode => h('PageIntro', props),
    Section: (props: Record<string, unknown>): ReactNode => h('Section', props),
}));

const sheet: { current: RouteSheetContent | null } = { current: null };
vi.mock('../../src/screens/route-sheet', () => ({
    useRouteSheet: (content: RouteSheetContent | null) => {
        sheet.current = content;
    },
}));

vi.mock('../../src/navigation/native-bar', () => ({ useNativeBar: () => undefined }));

const navigation = { navigate: vi.fn(), dispatch: vi.fn() };
vi.mock('@react-navigation/native', () => ({ useNavigation: () => navigation }));

vi.mock('../../src/i18n/use-t', async () => {
    const { en } = await import('../helpers/words');
    return { useSay: () => en };
});

const net = { connected: true as boolean | null };
vi.mock('../../src/platform/network', () => ({ network: { current: async () => ({ connected: net.connected }) } }));

const shell = { role: 'admin' };
vi.mock('../../src/shell/queries', () => ({
    shellQuery: () => () => undefined,
    shellRows: () => ({ workspace: { user: { role: shell.role } } }),
}));

// The scheduler's shell pulls, by hand (tests/sync/people-admin-scope.test.ts runs the real one).
const pulls = { begun: 0, answeredFrom: 0, listeners: new Set<(source: string) => void>() };
const answerShell = () => {
    pulls.answeredFrom = ++pulls.begun;
    pulls.listeners.forEach((listener) => listener('workspace'));
};

const server = {
    people: [] as unknown[],
    devices: [] as unknown[],
    impact: {} as unknown,
    calls: [] as { path: string; method: string; json?: unknown }[],
    /** A refusal for the next write: status and body. */
    refuse: null as { status: number; body: unknown } | null,
};
const failDevices = { next: false };
const fetch: AuthedFetch = async (path: string, init?: AuthedRequestInit) => {
    const method = init?.method ?? 'GET';
    server.calls.push(init?.json === undefined ? { path, method } : { path, method, json: init.json });
    const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (method === 'GET') {
        if (path === '/api/accounts/roster') {
            return answer(200, { people: server.people });
        }
        if (path.endsWith('/devices')) {
            if (failDevices.next) {
                failDevices.next = false;
                return answer(500, {});
            }
            return answer(200, { devices: server.devices });
        }
        if (path.endsWith('/deactivation-impact')) {
            return answer(200, server.impact);
        }
        return answer(404, {});
    }
    if (server.refuse !== null) {
        const { status, body } = server.refuse;
        server.refuse = null;
        return answer(status, body);
    }
    if (path === '/api/accounts') {
        return answer(201, {
            account: {},
            link: { url: 'https://acme.example.com/reset#t', expiresAt: '2026-12-30T00:00:00Z' },
        });
    }
    if (path.endsWith('/password-link')) {
        return answer(200, {
            url: 'https://acme.example.com/reset#u',
            expiresAt: '2026-12-30T00:00:00Z',
            emailed: false,
        });
    }
    return answer(200, { ok: true });
};

let scope: Record<string, unknown>;
const poke = vi.fn();
vi.mock('../../src/live', () => ({
    useWorkspaceScope: () => scope,
    useHasWorkspaceScope: () => true,
    useCollections: () => ({}),
    useLiveQuery: () => ({ data: [] }),
}));

const { PeopleScreen, PersonScreen } = await import('../../src/screens/people');

const person = (id: string, over: Record<string, unknown> = {}) => ({
    id: `acc-${id}`,
    userId: id,
    name: `${id[0]!.toUpperCase()}${id.slice(1)} Example`,
    email: `${id}@example.com`,
    role: 'member',
    status: 'active',
    deactivated: false,
    owner: false,
    signInLinkVia: null,
    lastActiveAt: '2026-12-22T10:00:00.000Z',
    sessions: 1,
    invite: null,
    reach: null,
    ...over,
});

const device = (id: string) => ({
    id,
    label: `Phone ${id}`,
    platform: 'android',
    variant: 'production',
    state: 'active',
    signInMethod: 'password',
    createdAt: '2026-10-02T12:00:00.000Z',
    lastSeenAt: '2026-12-22T11:00:00.000Z',
    current: false,
});

const rendered: ReactTestRenderer[] = [];
afterEach(() => {
    for (const renderer of rendered.splice(0)) {
        act(() => renderer.unmount());
    }
});
beforeEach(() => {
    // A fresh scope: a fresh People store.
    scope = {
        fetch,
        workspace: { id: 'ws-1', appUserId: 'ada' },
        scheduler: {
            status: () => ({ reconnecting: false }),
            poke,
            pullsBegun: () => pulls.begun,
            answeredFrom: () => pulls.answeredFrom,
            onAnswered: (listener: (source: string) => void) => {
                pulls.listeners.add(listener);
                return () => pulls.listeners.delete(listener);
            },
        },
    };
    server.people = [person('ada', { role: 'admin' }), person('bob')];
    server.devices = [];
    server.impact = { sessions: 1, refusal: null, keys: [], rooms: {}, owned: {} };
    server.calls = [];
    server.refuse = null;
    pulls.begun = 0;
    pulls.answeredFrom = 0;
    pulls.listeners.clear();
    sheet.current = null;
    net.connected = true;
    shell.role = 'admin';
    announce.mockClear();
    poke.mockClear();
    navigation.dispatch.mockClear();
});

const settle = () => act(async () => {});

async function render(element: ReactElement) {
    let renderer!: ReactTestRenderer;
    await act(async () => {
        renderer = create(element);
    });
    rendered.push(renderer);
    await settle();
    await settle();
    const all = (id: string) =>
        renderer.root.findAll((node) => node.props.testID === id && typeof node.type === 'string');
    const byId = (id: string) => {
        const found = all(id);
        if (found.length === 0) {
            throw new Error(`no ${id}`);
        }
        return found[0]!;
    };
    const has = (id: string) => all(id).length > 0;
    const press = async (id: string) => {
        await act(async () => byId(id).props.onPress());
        await settle();
        await settle();
    };
    /** A host element in the sheet's body, by testID. */
    const inSheet = (id: string) => {
        let sheetRenderer!: ReactTestRenderer;
        act(() => {
            sheetRenderer = create(sheet.current!.body as ReactElement);
        });
        const node = sheetRenderer.root.findAll(
            (entry) => entry.props.testID === id && typeof entry.type === 'string',
        )[0];
        return { node, sheetRenderer };
    };
    const pressInSheet = async (id: string) => {
        const { node, sheetRenderer } = inSheet(id);
        if (node === undefined) {
            throw new Error(`no ${id} in the sheet`);
        }
        await act(async () => node.props.onPress());
        await settle();
        await settle();
        act(() => sheetRenderer.unmount());
    };
    const writes = () => server.calls.filter((call) => call.method !== 'GET');
    return { renderer, byId, has, press, inSheet, pressInSheet, writes };
}

const bobPage = () => render(h(PersonScreen as never, { route: { params: { id: 'acc-bob' } } }));

describe('People, rendered', () => {
    it('lists the people for an admin, opening a person’s page', async () => {
        const page = await render(h(PeopleScreen));
        expect(page.byId('person-acc-ada-name').props.children).toBe('Ada Example');
        expect(page.byId('person-acc-bob-email').props.children).toBe('bob@example.com');
        await page.press('person-acc-bob');
        expect(navigation.dispatch).toHaveBeenCalledWith({
            type: 'NAVIGATE',
            payload: { name: 'Person', params: { id: 'acc-bob' } },
        });
    });

    it('shows a member nothing and reads nothing', async () => {
        shell.role = 'member';
        const page = await render(h(PeopleScreen));
        expect(page.has('people-not-admin')).toBe(true);
        expect(page.has('people-invite')).toBe(false);
        expect(page.has('people-list')).toBe(false);
        expect(server.calls).toEqual([]);
    });

    it('invites a person and shows the password link to send', async () => {
        const page = await render(h(PeopleScreen));
        await page.press('people-invite');
        expect(sheet.current?.title).toBe('Invite people');
        const field = (id: string) => {
            const { node, sheetRenderer } = page.inSheet(id);
            const props = node!.props as { onChangeText: (text: string) => void };
            act(() => sheetRenderer.unmount());
            return props;
        };
        const name = field('people-invite-name');
        await act(async () => name.onChangeText('Bob Builder'));
        const email = field('people-invite-email');
        await act(async () => email.onChangeText('bob@example.com'));
        await page.pressInSheet('people-invite-submit');
        expect(page.writes()).toEqual([
            {
                path: '/api/accounts',
                method: 'POST',
                json: { name: 'Bob Builder', email: 'bob@example.com', role: 'member' },
            },
        ]);
        expect(page.inSheet('password-link-url').node!.props.children).toBe('https://acme.example.com/reset#t');
        expect(announce).toHaveBeenCalledWith('Bob Builder added');
    });
});

describe('a person, rendered', () => {
    it('offers the web’s actions, worded as the web', async () => {
        const page = await bobPage();
        expect(page.byId('person-name').props.children).toBe('Bob Example');
        expect(page.byId('person-password-link').props.label).toBe('Password link');
        expect(page.byId('person-sign-out').props.label).toBe('Sign out everywhere');
        expect(page.byId('person-deactivate').props.label).toBe('Deactivate Bob');
        expect(page.has('person-sign-in-link')).toBe(false);
        expect(page.has('person-reactivate')).toBe(false);
    });

    it('signs them out everywhere only after its question; Cancel sends nothing', async () => {
        const page = await bobPage();
        await page.press('person-sign-out');
        expect(sheet.current?.title).toBe('Sign Bob Example out everywhere?');
        await page.pressInSheet('person-sign-out-sheet-cancel');
        expect(sheet.current).toBeNull();
        expect(page.writes()).toEqual([]);
        await page.press('person-sign-out');
        await page.pressInSheet('person-sign-out-sheet-confirm');
        expect(page.writes()).toEqual([{ path: '/api/accounts/acc-bob/sessions', method: 'DELETE' }]);
        expect(page.byId('person-notice').props.children).toBe('Bob Example is signed out everywhere');
        expect(announce).toHaveBeenCalledWith('Bob Example is signed out everywhere');
        // The roster and the devices are read again after it.
        expect(
            server.calls
                .slice(-2)
                .map((call) => call.path)
                .sort(),
        ).toEqual(['/api/accounts/acc-bob/devices', '/api/accounts/roster']);
    });

    it('deactivates after the impact preview, and shows them deactivated', async () => {
        const page = await bobPage();
        await page.press('person-deactivate');
        expect(sheet.current?.title).toBe('Deactivate Bob Example?');
        await settle();
        // The body reads the impact as it mounts.
        const { node, sheetRenderer } = page.inSheet('person-deactivate-sheet-confirm');
        await act(async () => {});
        const ready = sheetRenderer.root.findAll(
            (entry) => entry.props.testID === 'person-deactivate-sheet-confirm' && typeof entry.type === 'string',
        )[0]!;
        expect(node).toBeDefined();
        expect(ready.props.disabled).toBe(false);
        server.people = [person('ada', { role: 'admin' }), person('bob', { status: 'deactivated', deactivated: true })];
        await act(async () => ready.props.onPress());
        await settle();
        await settle();
        act(() => sheetRenderer.unmount());
        expect(page.writes()).toEqual([{ path: '/api/accounts/acc-bob/deactivate', method: 'POST', json: {} }]);
        expect(page.byId('person-notice').props.children).toBe('Bob Example deactivated');
        expect(page.byId('person-reactivate').props.label).toBe('Reactivate Bob');
        expect(page.has('person-deactivate')).toBe(false);
    });

    it('keeps Deactivate off while the server would refuse it, saying why', async () => {
        server.impact = { sessions: 1, refusal: 'Keep at least one admin.', keys: [], rooms: {}, owned: {} };
        const page = await bobPage();
        await page.press('person-deactivate');
        const { sheetRenderer } = page.inSheet('person-deactivate-sheet-confirm');
        await act(async () => {});
        const find = (id: string) =>
            sheetRenderer.root.findAll((entry) => entry.props.testID === id && typeof entry.type === 'string')[0]!;
        expect(find('person-deactivate-sheet-confirm').props.disabled).toBe(true);
        expect(find('person-deactivate-refusal').props.children).toBe('Keep at least one admin.');
        act(() => sheetRenderer.unmount());
    });

    it('reactivates after its question, in the web’s words', async () => {
        server.people = [person('ada', { role: 'admin' }), person('bob', { status: 'deactivated', deactivated: true })];
        const page = await bobPage();
        await page.press('person-reactivate');
        expect(sheet.current?.title).toBe('Reactivate Bob Example?');
        await page.pressInSheet('person-reactivate-sheet-confirm');
        expect(page.writes()).toEqual([{ path: '/api/accounts/acc-bob/reactivate', method: 'POST', json: {} }]);
        expect(page.byId('person-notice').props.children).toBe('Bob Example can sign in again');
    });

    it('makes a password link and shows it to send', async () => {
        const page = await bobPage();
        await page.press('person-password-link');
        expect(sheet.current?.testID).toBe('person-link-sheet');
        expect(page.inSheet('password-link-url').node!.props.children).toBe('https://acme.example.com/reset#u');
    });

    it('sends nothing offline and says so', async () => {
        const page = await bobPage();
        net.connected = false;
        await page.press('person-password-link');
        expect(page.writes()).toEqual([]);
        expect(page.byId('person-notice').props.children).toBe('Needs a connection');
        expect(announce).toHaveBeenCalledWith('Needs a connection');
    });

    it('a refusal that says they aren’t an admin now hides every control', async () => {
        const page = await bobPage();
        server.refuse = { status: 403, body: { error: 'Only an admin can change this.', code: 'access.admin_only' } };
        await page.press('person-password-link');
        expect(page.has('person-not-admin')).toBe(true);
        expect(page.has('person-actions')).toBe(false);
        expect(poke).toHaveBeenCalled();
    });

    it('another refusal says the web’s words for its code and reads the list again', async () => {
        const page = await bobPage();
        server.refuse = { status: 403, body: { error: 'x', code: 'auth.owner_only' } };
        await page.press('person-password-link');
        expect(page.byId('person-notice').props.children).toMatch(/^This is the workspace owner’s account/);
        expect(server.calls.slice(-2).some((call) => call.path === '/api/accounts/roster')).toBe(true);
    });

    it('the owner’s account is read-only to another admin', async () => {
        server.people = [person('ada', { role: 'admin' }), person('bob', { role: 'admin', owner: true })];
        server.devices = [device('p1')];
        const page = await bobPage();
        expect(page.has('person-password-link')).toBe(false);
        expect(page.has('person-sign-out')).toBe(false);
        expect(page.has('person-deactivate')).toBe(false);
        expect(page.byId('person-actions').props.footer).toBe(
            'The workspace owner’s account: only the owner can change it',
        );
        expect(page.has('device-p1-sign-out')).toBe(false);
    });

    it('my own page points at My devices for signing out', async () => {
        const page = await render(h(PersonScreen as never, { route: { params: { id: 'acc-ada' } } }));
        expect(page.has('person-sign-out')).toBe(false);
        await page.press('person-my-devices');
        expect(navigation.navigate).toHaveBeenCalledWith('Devices');
    });

    it('erases one of their devices after its question', async () => {
        server.devices = [device('p1')];
        const page = await bobPage();
        expect(page.byId('device-p1-details').props.children).toMatch(/^Android · by Password/);
        await page.press('device-p1-erase');
        expect(sheet.current?.title).toBe('Sign out and erase Phone p1?');
        await page.pressInSheet('person-device-erase-sheet-confirm');
        expect(page.writes()).toEqual([{ path: '/api/accounts/acc-bob/devices/p1?erase=1', method: 'DELETE' }]);
        expect(page.byId('person-notice').props.children).toBe('Phone p1 signed out; it erases its copy');
    });

    it('after Sign out everywhere, their still-active phone can be erased', async () => {
        server.devices = [device('p1')];
        const page = await bobPage();
        await page.press('person-sign-out');
        server.devices = [{ ...device('p1'), signInMethod: null }];
        await page.pressInSheet('person-sign-out-sheet-confirm');
        expect(page.byId('device-p1-details').props.children).toMatch(/Signed out/);
        expect(page.has('device-p1-erase')).toBe(true);
        await page.press('device-p1-erase');
        await page.pressInSheet('person-device-erase-sheet-confirm');
        expect(page.writes().at(-1)).toEqual({ path: '/api/accounts/acc-bob/devices/p1?erase=1', method: 'DELETE' });
    });

    it('a phone whose session expired still offers Sign out and erase', async () => {
        server.devices = [{ ...device('p2'), signInMethod: null }];
        const page = await bobPage();
        expect(page.has('device-p2-sign-out')).toBe(true);
        expect(page.has('device-p2-erase')).toBe(true);
    });

    it('a devices read that fails after an erase keeps the erased phone, with Try again', async () => {
        server.devices = [device('p1')];
        const page = await bobPage();
        await page.press('device-p1-erase');
        failDevices.next = true;
        await page.pressInSheet('person-device-erase-sheet-confirm');
        expect(page.byId('device-p1-details').props.children).toMatch(/erase requested/);
        expect(page.has('device-p1-erase')).toBe(false);
        expect(page.byId('person-devices-stale').props.children).toBe(
            'Could not load the devices again. This list may be out of date.',
        );
        await page.press('person-devices-refresh');
        expect(page.has('person-devices-stale')).toBe(false);
    });

    it('a denial stays until a shell pull begun after it answers, then reads again', async () => {
        const page = await bobPage();
        server.refuse = { status: 403, body: { code: 'access.admin_only' } };
        await page.press('person-password-link');
        expect(page.has('person-not-admin')).toBe(true);
        server.refuse = null;
        await act(async () => page.renderer.update(h(PersonScreen as never, { route: { params: { id: 'acc-bob' } } })));
        await settle();
        expect(page.has('person-not-admin')).toBe(true);
        // The shell answers, unchanged, still saying admin.
        await act(async () => answerShell());
        await settle();
        await settle();
        expect(page.has('person-not-admin')).toBe(false);
        expect(page.byId('person-password-link').props.label).toBe('Password link');
    });
});
