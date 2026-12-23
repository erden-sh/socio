import { createElement as h, type ReactElement, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SpacePeopleView } from '@socio/shared/space-memory';

import type { RouteSheetContent } from '../../src/screens/route-sheet';
import type { SpaceAdmin } from '../../src/screens/space-admin-flow';
import { en } from '../helpers/words';

// A Space's Settings tab and its memory's Approve and Reject, rendered: an
// editor's name, people menus and Add a person, a reader's read-only rows;
// then the screen's flow (`useSpaceAdmin`): Approve goes at once, Remove asks
// first in a system alert with Cancel the default and goes only on its
// confirm, a refusal says the web's words, offline nothing is asked or sent,
// and a removal that leaves the person no view of the Space goes back only
// from the Space's page still on top of its own stack. React Native's views
// and the app's primitives are host elements with their props as given.

const alerts: { title: string; message: string; buttons: { text: string; style?: string; onPress?: () => void }[] }[] =
    [];
vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        View: host('View'),
        Pressable: host('Pressable'),
        AccessibilityInfo: { announceForAccessibility: vi.fn() },
        Alert: {
            alert: (title: string, message: string, buttons: (typeof alerts)[number]['buttons']) =>
                alerts.push({ title, message, buttons }),
        },
    };
});

vi.mock('../../src/ui', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        AppSymbol: host('AppSymbol'),
        Button: host('Button'),
        GroupedCard: host('GroupedCard'),
        SearchField: host('SearchField'),
        SegmentedControl: host('SegmentedControl'),
        Text: host('Text'),
    };
});

vi.mock('../../src/screens/shell-parts', () => ({
    ListRow: (props: Record<string, unknown>) => h('ListRow', props, props.trailing as ReactNode),
    Section: (props: { title: string; children: ReactNode }) => h('Section', props, props.children),
}));

vi.mock('../../src/screens/action-menu', () => ({
    ActionMenu: (props: { children: ReactNode }) => h('ActionMenu', props, props.children),
    TextPrompt: (props: Record<string, unknown>) => h('TextPrompt', props),
}));

const opened: string[] = [];
vi.mock('../../src/screens/open-link', () => ({ useOpenLink: () => (href: string) => opened.push(href) }));

vi.mock('../../src/i18n/use-t', async () => {
    const { en: english } = await import('../helpers/words');
    return { useSay: () => (line: Parameters<typeof english>[0]) => english(line) };
});

// The Space's own (tab) stack: the Spaces under the Space.
const SPACE = 'Space-ops-1';
const stack = { index: 1, routes: [{ key: 'SpacesRoot-1' }, { key: SPACE }] };
const setStack = (keys: readonly string[]) => {
    stack.routes = keys.map((key) => ({ key }));
    stack.index = keys.length - 1;
};
const nav = {
    getState: vi.fn(() => ({ ...stack, routes: [...stack.routes] })),
    goBack: vi.fn(() => setStack(stack.routes.slice(0, -1).map((route) => route.key))),
    dispatch: vi.fn(),
};
vi.mock('@react-navigation/native', () => ({ useNavigation: () => nav, useRoute: () => ({ key: SPACE }) }));

const sheet: { content: RouteSheetContent | null; dismiss: (() => void) | null } = { content: null, dismiss: null };
vi.mock('../../src/screens/route-sheet', () => ({
    useRouteSheet: (content: RouteSheetContent | null, dismiss: () => void) => {
        sheet.content = content;
        sheet.dismiss = dismiss;
    },
}));

const net = { connected: true as boolean | null };
vi.mock('../../src/platform/network', () => ({
    network: { current: async () => ({ connected: net.connected }) },
}));

const requests: string[] = [];
const answers = { status: 200, body: { ok: true } as unknown, hold: null as Promise<void> | null };
const refreshed: string[] = [];
const scope = {
    fetch: async (path: string, init: { method?: string } = {}) => {
        requests.push(`${init.method ?? 'GET'} ${path}`);
        await answers.hold;
        return new Response(JSON.stringify(answers.body), { status: answers.status });
    },
    pages: {
        sections: {
            item: (key: string) => ({
                key,
                refresh: async () => {
                    refreshed.push(key);
                    return { outcome: 'fresh' };
                },
            }),
            put: vi.fn(async () => {}),
        },
        spaceGeneration: () => 0,
    },
    scheduler: { status: () => ({ reconnecting: false }), poke: vi.fn() },
    workspace: { appUserId: 'u-ada' },
};
vi.mock('../../src/live', () => ({
    useWorkspaceScope: () => scope,
    useSpaceSection: () => ({ value: null, settled: false, failed: false, gone: false, fetchedAt: null }),
}));

const { SettingsBody } = await import('../../src/screens/space-settings');
const { DecideButtons } = await import('../../src/screens/space-sections');
const { useSpaceAdmin } = await import('../../src/screens/space-admin-flow');
const { settingsView } = await import('../../src/shell/space-settings');

const PEOPLE: SpacePeopleView = {
    spaceId: 'ops',
    membersOnly: true,
    people: [
        { userId: 'u-ada', name: 'Ada', role: 'editor', addedBy: null, addedAt: 1 },
        { userId: 'u-bob', name: 'Bob', role: 'member', addedBy: 'u-ada', addedAt: 2 },
    ],
    access: 'editor',
    candidates: [
        { id: 'u-eve', name: 'Eve' },
        { id: 'u-zoe', name: 'Zoë' },
    ],
};

let renderer: ReactTestRenderer | null = null;
afterEach(() => {
    act(() => renderer?.unmount());
    renderer = null;
});
beforeEach(() => {
    requests.length = 0;
    refreshed.length = 0;
    alerts.length = 0;
    opened.length = 0;
    answers.status = 200;
    answers.body = { ok: true };
    answers.hold = null;
    net.connected = true;
    sheet.content = null;
    setStack(['SpacesRoot-1', SPACE]);
    nav.goBack.mockClear();
    nav.dispatch.mockClear();
    scope.scheduler.poke.mockClear();
    scope.pages.sections.put.mockClear();
});

function render(node: ReactElement) {
    act(() => {
        renderer = create(node);
    });
    return renderer!;
}

const byId = (root: ReactTestRenderer | ReactTestInstance, testID: string) =>
    ('root' in root ? root.root : root).find((node) => node.props.testID === testID && typeof node.type === 'string');
const allById = (root: ReactTestRenderer, testID: string) =>
    root.root.findAll((node) => node.props.testID === testID && typeof node.type === 'string');

/** Lets the flow's promises (the network read, the request, its answer) settle. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

const fakeAdmin = (over: Partial<SpaceAdmin> = {}): SpaceAdmin => ({
    busy: null,
    notice: null,
    decide: vi.fn(),
    rename: vi.fn(async () => undefined),
    setRole: vi.fn(),
    add: vi.fn(),
    askRemove: vi.fn(),
    ...over,
});

describe('the Settings tab', () => {
    const body = (people: SpacePeopleView, admin: SpaceAdmin) =>
        h(SettingsBody, {
            spaceId: 'ops',
            name: 'Ops',
            view: settingsView(people, 'u-ada'),
            membersOnly: people.membersOnly,
            selfAdmin: false,
            admin,
        });

    it('gives an editor Rename, who sees it with Change it on the web, role menus and Add a person', () => {
        const admin = fakeAdmin();
        const shown = render(body(PEOPLE, admin));
        expect(byId(shown, 'space-settings-rename').props).toMatchObject({
            title: 'Ops',
            accessibilityLabel: 'Space name, Ops',
        });
        expect(byId(shown, 'space-settings-audience-note').props.children).toMatch(/^Private: only its people/);
        act(() => byId(shown, 'space-settings-audience-web').props.onPress());
        expect(opened).toEqual(['/spaces/ops/settings']);

        const menu = shown.root.find((node) => node.props.testID === 'space-person-menu-u-bob');
        expect(menu.props.label).toBe('Bob’s role, Member');
        expect(menu.props.request.actions.map((action: { label: string }) => action.label)).toEqual([
            'Editor',
            'Member',
            'Remove',
        ]);
        act(() => menu.props.request.onAction('role:editor'));
        expect(admin.setRole).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u-bob' }), 'editor');
        act(() => menu.props.request.onAction('remove'));
        expect(admin.askRemove).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u-bob' }), true, false);
    });

    it('opens the prompt to rename, and closes it once the name is saved', async () => {
        const admin = fakeAdmin();
        const shown = render(body(PEOPLE, admin));
        act(() => byId(shown, 'space-settings-rename').props.onPress());
        const prompt = byId(shown, 'space-rename');
        expect(prompt.props).toMatchObject({ title: 'Name', label: 'Space name', initial: 'Ops', maxLength: 60 });
        await act(async () => {
            await expect(prompt.props.onSave('Studio')).resolves.toBeUndefined();
        });
        expect(admin.rename).toHaveBeenCalledWith('Studio');
        expect(allById(shown, 'space-rename')).toEqual([]);
    });

    it('keeps the prompt up with the refusal when the rename is refused, and sends nothing for the same name', async () => {
        const admin = fakeAdmin({ rename: vi.fn(async () => 'Only this Space’s editors can do that.') });
        const shown = render(body(PEOPLE, admin));
        act(() => byId(shown, 'space-settings-rename').props.onPress());
        await act(async () => {
            await expect(byId(shown, 'space-rename').props.onSave('Ops')).resolves.toBeUndefined();
        });
        expect(admin.rename).not.toHaveBeenCalled();
        act(() => byId(shown, 'space-settings-rename').props.onPress());
        await act(async () => {
            await expect(byId(shown, 'space-rename').props.onSave('Studio')).resolves.toBe(
                'Only this Space’s editors can do that.',
            );
        });
        expect(allById(shown, 'space-rename')).toHaveLength(1);
        act(() => byId(shown, 'space-rename').props.onCancel());
        expect(allById(shown, 'space-rename')).toEqual([]);
    });

    it('adds a person from the sheet with the role chosen there', () => {
        const admin = fakeAdmin();
        const shown = render(body(PEOPLE, admin));
        act(() => byId(shown, 'space-settings-add').props.onPress());
        expect(sheet.content?.title).toBe('Choose a person');
        const drawSheet = () => {
            let drawn: ReactTestRenderer | null = null;
            act(() => {
                drawn = create(h('Root', null, sheet.content!.body));
            });
            return drawn!;
        };
        let inSheet = drawSheet();
        expect(byId(inSheet, 'space-add-role').props.selected).toBe('member');
        act(() => byId(inSheet, 'space-add-role').props.onSelect('editor'));
        inSheet = drawSheet();
        act(() => byId(inSheet, 'space-add-search').props.onChangeText('zoe'));
        inSheet = drawSheet();
        expect(allById(inSheet, 'space-add-pick-u-eve')).toEqual([]);
        act(() => byId(inSheet, 'space-add-pick-u-zoe').props.onPress());
        expect(admin.add).toHaveBeenCalledWith('u-zoe', 'editor');
        expect(sheet.content).toBeNull();
    });

    it('shows a reader the people and their roles, and nothing to change', () => {
        const shown = render(body({ ...PEOPLE, access: 'reader', candidates: [] }, fakeAdmin()));
        expect(allById(shown, 'space-settings-rename')).toEqual([]);
        expect(allById(shown, 'space-settings-audience-web')).toEqual([]);
        expect(allById(shown, 'space-settings-add')).toEqual([]);
        expect(shown.root.findAll((node) => node.props.testID === 'space-person-menu-u-bob')).toEqual([]);
        expect(byId(shown, 'space-person-u-bob').props.accessibilityLabel).toBe('Bob, Member');
    });

    it('says what came of a change under the people', () => {
        const shown = render(
            body(
                PEOPLE,
                fakeAdmin({ notice: { place: 'people', line: { key: 'app.spaces:settings.needs-connection' } } }),
            ),
        );
        expect(byId(shown, 'space-settings-people-notice').props.children).toBe('Needs a connection');
    });
});

describe('a proposal’s buttons', () => {
    it('Approve and Reject decide; the others wait while one is out', () => {
        const onDecide = vi.fn();
        const shown = render(h(DecideButtons, { id: 'v1', busy: null, onDecide }));
        expect(byId(shown, 'space-memory-approve-v1').props.label).toBe('Approve');
        expect(byId(shown, 'space-memory-reject-v1').props).toMatchObject({ label: 'Reject', variant: 'ghost' });
        act(() => byId(shown, 'space-memory-approve-v1').props.onPress());
        act(() => byId(shown, 'space-memory-reject-v1').props.onPress());
        expect(onDecide.mock.calls).toEqual([['approve'], ['reject']]);
        act(() => shown.update(h(DecideButtons, { id: 'v1', busy: 'decide:v1', onDecide })));
        expect(byId(shown, 'space-memory-approve-v1').props.busy).toBe(true);
        expect(byId(shown, 'space-memory-reject-v1').props.disabled).toBe(true);
        act(() => shown.update(h(DecideButtons, { id: 'v1', busy: 'decide:v2', onDecide })));
        expect(byId(shown, 'space-memory-approve-v1').props).toMatchObject({ busy: false, disabled: true });
    });
});

describe('the screen’s flow', () => {
    let admin: SpaceAdmin;
    function Probe() {
        admin = useSpaceAdmin('ops');
        return null;
    }
    const bob = () => settingsView(PEOPLE, 'u-ada').people[1]!;
    const ada = () => settingsView(PEOPLE, 'u-ada').people[0]!;
    const press = (label: string) => {
        const button = alerts.at(-1)!.buttons.find((item) => item.text === label)!;
        button.onPress?.();
    };
    /** Holds the server's answer until the returned function lets it go. */
    const holdAnswer = () => {
        let release = () => {};
        answers.hold = new Promise<void>((resolve) => {
            release = resolve;
        });
        return release;
    };

    it('approves at once, reads the memory again and says so', async () => {
        render(h(Probe));
        act(() => admin.decide('v1', 'approve'));
        await settle();
        expect(requests).toEqual(['POST /api/spaces/ops/memory/proposals/v1/approve']);
        expect(refreshed).toEqual(['ops/memory']);
        expect(admin.busy).toBeNull();
        expect(admin.notice?.place).toBe('memory');
        expect(en(admin.notice!.line)).toBe('Approved. Socios use it now.');
    });

    it('says a refusal in the web’s words, and goes the lost-Space way on a 403', async () => {
        answers.status = 403;
        answers.body = { error: 'Only editors.', code: 'spaces.editors_only' };
        render(h(Probe));
        act(() => admin.decide('v1', 'reject'));
        await settle();
        expect(en(admin.notice!.line)).toBe('Only this Space’s editors can do that.');
        expect(scope.scheduler.poke).toHaveBeenCalledOnce();
    });

    it('asks before removing, Cancel first and the default; Cancel sends nothing', async () => {
        render(h(Probe));
        act(() => admin.askRemove(bob(), true, false));
        await settle();
        expect(alerts).toHaveLength(1);
        expect(alerts[0]!.title).toBe('Remove Bob');
        expect(alerts[0]!.message).toMatch(/^Unless Bob is a workspace admin, they stop seeing this private Space/);
        expect(alerts[0]!.buttons.map((button) => [button.text, button.style])).toEqual([
            ['Cancel', 'cancel'],
            ['Remove', 'destructive'],
        ]);
        press('Cancel');
        await settle();
        expect(requests).toEqual([]);
    });

    it('tells a workspace admin removing themselves that they keep the Space', async () => {
        render(h(Probe));
        act(() => admin.askRemove(ada(), true, true));
        await settle();
        expect(alerts[0]!.title).toBe('Remove Ada');
        expect(alerts[0]!.message).toBe(
            'You are no longer one of this Space’s people. As a workspace admin you still see it and approve its memory.',
        );
    });

    it('removes on the confirm and puts the people the server answers', async () => {
        answers.body = { ...PEOPLE, people: [PEOPLE.people[0]] };
        render(h(Probe));
        act(() => admin.askRemove(bob(), true, false));
        await settle();
        act(() => press('Remove'));
        await settle();
        expect(requests).toEqual(['DELETE /api/spaces/ops/people/u-bob']);
        expect(scope.pages.sections.put).toHaveBeenCalledWith('ops/people', {
            section: 'people',
            people: answers.body,
        });
        expect(nav.goBack).not.toHaveBeenCalled();
    });

    it('goes back once the person removed themselves from a private Space', async () => {
        render(h(Probe));
        act(() => admin.askRemove(ada(), true, false));
        await settle();
        act(() => press('Remove'));
        await settle();
        expect(nav.goBack).toHaveBeenCalledOnce();
        expect(scope.scheduler.poke).toHaveBeenCalled();
    });

    it('opens the Spaces when nothing is under the Space', async () => {
        setStack([SPACE]);
        render(h(Probe));
        act(() => admin.askRemove(ada(), true, false));
        await settle();
        act(() => press('Remove'));
        await settle();
        expect(nav.goBack).not.toHaveBeenCalled();
        expect(nav.dispatch).toHaveBeenCalledWith({ type: 'NAVIGATE', payload: { name: 'Spaces' } });
    });

    it('leaves the person where they went when the answer comes after Back', async () => {
        const release = holdAnswer();
        render(h(Probe));
        act(() => admin.askRemove(ada(), true, false));
        await settle();
        act(() => press('Remove'));
        await settle();
        setStack(['SpacesRoot-1']);
        act(() => renderer!.unmount());
        renderer = null;
        release();
        await settle();
        expect(nav.goBack).not.toHaveBeenCalled();
        expect(nav.dispatch).not.toHaveBeenCalled();
        // The shell is still pulled, so the phone drops the Space.
        expect(scope.scheduler.poke).toHaveBeenCalled();
    });

    it('leaves the page the person pushed over the Space as the answer comes', async () => {
        const release = holdAnswer();
        render(h(Probe));
        act(() => admin.askRemove(ada(), true, false));
        await settle();
        act(() => press('Remove'));
        await settle();
        setStack(['SpacesRoot-1', SPACE, 'Page-p1']);
        release();
        await settle();
        expect(nav.goBack).not.toHaveBeenCalled();
        expect(nav.dispatch).not.toHaveBeenCalled();
        expect(stack.routes.map((route) => route.key)).toEqual(['SpacesRoot-1', SPACE, 'Page-p1']);
    });

    it('offline asks nothing and sends nothing', async () => {
        net.connected = false;
        render(h(Probe));
        act(() => admin.askRemove(bob(), false, false));
        await settle();
        expect(alerts).toEqual([]);
        expect(admin.notice).toEqual({ place: 'people', line: { key: 'app.spaces:settings.needs-connection' } });
        act(() => admin.decide('v1', 'approve'));
        await settle();
        expect(requests).toEqual([]);
        expect(en(admin.notice!.line)).toBe('Needs a connection');
        expect(admin.notice!.place).toBe('memory');
    });

    it('a refused rename goes back to its prompt, not under the name', async () => {
        answers.status = 400;
        answers.body = { error: 'x', code: 'spaces.name_invalid' };
        render(h(Probe));
        let why: unknown;
        await act(async () => {
            why = await admin.rename(' ');
        });
        expect(en(why as never)).toBe('Enter a Space name (up to 60 characters).');
        expect(admin.notice).toBeNull();
        answers.status = 200;
        answers.body = { id: 'ops', name: 'Studio' };
        await act(async () => {
            why = await admin.rename('Studio');
        });
        expect(why).toBeUndefined();
        expect(en(admin.notice!.line)).toBe('Space renamed.');
        expect(requests).toEqual(['PATCH /api/spaces/ops', 'PATCH /api/spaces/ops']);
    });
});
