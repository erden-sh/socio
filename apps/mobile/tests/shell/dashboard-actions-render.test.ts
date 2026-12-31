import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    DASHBOARD_ROUTE_CODES,
    type DashboardListResponse,
    type DashboardResponse,
    type DashboardSummary,
} from '@socio/shared/dashboards/api';

import { createDashboardCopies, type StoredDashboard } from '../../src/sync/dashboard-copies';
import type { DashboardReader, DashboardReadState } from '../../src/sync/dashboard-reader';
import { DashboardSourceError } from '../../src/sync/dashboard-source';

// Publish, Return to draft and Unshare as the screen offers them, rendered:
// the ⋯ and Publish only for what the server says the person may do, each
// confirmed in the system's own dialog on both platforms, which says who
// loses or gains access, then a toast, or the checks to fix with their
// figures. Then the Dashboards list under the screen, which follows, and both
// screens reading again by themselves after an outage. React
// Native's views are host elements, its dialogs fakes; the reader is a fake
// (tests/sync/dashboard-actions.test.ts has the real one).

const native = vi.hoisted(() => ({
    os: 'ios' as 'ios' | 'android',
    alert: vi.fn(),
    sheet: vi.fn(),
    haptic: vi.fn(),
    focused: true,
}));
const live = vi.hoisted(() => ({ scope: null as unknown, workspace: null as unknown }));
const readers = vi.hoisted(() => new Map<string, unknown>());

vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        View: host('View'),
        Pressable: host('Pressable'),
        ScrollView: host('ScrollView'),
        ActivityIndicator: host('ActivityIndicator'),
        TextInput: host('TextInput'),
        Platform: {
            get OS() {
                return native.os;
            },
        },
        Alert: { alert: native.alert },
        ActionSheetIOS: { showActionSheetWithOptions: native.sheet },
        AccessibilityInfo: {},
        useWindowDimensions: () => ({ width: 400, height: 800, fontScale: 1, scale: 2 }),
    };
});
vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Defs: 'Defs',
    LinearGradient: 'LinearGradient',
    Rect: 'Rect',
    Stop: 'Stop',
}));
vi.mock('@react-native-menu/menu', () => ({ MenuView: 'MenuView' }));
vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock('@react-navigation/native', () => {
    const navigation = { isFocused: () => native.focused, dispatch: vi.fn() };
    return { useNavigation: () => navigation };
});
const bar = vi.hoisted(() => ({
    title: '',
    right: [] as { id: string; menu?: { onAction: (name: string) => void } }[],
}));
const last = vi.hoisted(() => ({ screen: '' }));
const timed = vi.hoisted(() => ({ frames: [] as [string, boolean][] }));
vi.mock('../../src/platform/cold-start', () => ({
    useFirstFrameWithData: (screen: string, hasData: boolean) => timed.frames.push([screen, hasData]),
}));
vi.mock('../../src/navigation/native-bar', () => ({
    useNativeBar: (shown: { title: string; right?: typeof bar.right }) => {
        bar.title = shown.title;
        bar.right = shown.right ?? [];
    },
}));
vi.mock('../../src/sync/dashboard-reader', async (original) => ({
    ...(await original<typeof import('../../src/sync/dashboard-reader')>()),
    createDashboardReader: ({ id }: { id: string }) => readers.get(id),
}));
const sheets = vi.hoisted(() => ({ share: null as { body: unknown } | null }));
vi.mock('../../src/screens/route-sheet', () => ({
    useRouteSheet: (content: { testID: string; body: unknown } | null) => {
        if (content === null || content.testID === 'dashboard-share') {
            sheets.share = content;
        }
    },
}));
const said = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock('../../src/navigation/screen-focus', () => ({ useScreenFocused: () => native.focused }));
vi.mock('../../src/screens/open-link', () => ({ useOpenLink: () => () => {} }));
vi.mock('../../src/screens/dataset-date-field', () => ({ DateField: 'DateField' }));
vi.mock('../../src/screens/dashboard-window', () => ({ CustomWindow: 'CustomWindow' }));
vi.mock('../../src/navigation/tabs', () => ({ dashboardAction: vi.fn() }));
vi.mock('../../src/platform/approval-feedback', () => ({ approvalFeedback: native.haptic }));
vi.mock('../../src/screens/cover-aware-modal', () => ({ CoverAwareModal: 'CoverAwareModal' }));
vi.mock('../../src/screens/chat-markdown', () => ({ MarkdownBlock: 'MarkdownBlock' }));
vi.mock('../../src/screens/dashboard-chart', () => ({ DashboardChart: 'DashboardChart', Sparkline: 'Sparkline' }));
vi.mock('../../src/screens/module-icons', () => ({ MODULE_ICONS: {} }));
vi.mock('../../src/screens/shell-parts', () => ({
    ListRow: 'ListRow',
    Section: 'Section',
    StatusBanners: 'StatusBanners',
    useRememberScreen: (screen: string) => {
        last.screen = screen;
    },
}));
vi.mock('../../src/i18n/use-t', async () => {
    const { en } = await import('../helpers/words');
    return { useSay: () => (line: Parameters<typeof en>[0]) => en(line) };
});
vi.mock('../../src/theme/scheme', () => ({
    useScheme: () => 'light',
    useColors: () => new Proxy({}, { get: () => '#000' }),
}));
const pull = vi.hoisted(() => ({ refresh: (): Promise<unknown> => Promise.resolve() }));
vi.mock('../../src/ui', () => ({
    AppSymbol: 'AppSymbol',
    Banner: 'Banner',
    Button: 'Button',
    GlassSurface: 'GlassSurface',
    Screen: 'Screen',
    Text: 'Text',
    ToneTile: 'ToneTile',
    textMetrics: () => ({}),
    usePullToRefresh: (refresh: typeof pull.refresh) => {
        pull.refresh = refresh;
        return null;
    },
}));
vi.mock('../../src/ui/empty-state', () => ({ EmptyState: 'EmptyState', useWayBack: () => null }));
vi.mock('../../src/ui/announce', () => ({ announce: (line: string) => said.lines.push(line) }));
vi.mock('../../src/live', () => ({
    useCollections: () => ({}),
    useHasWorkspaceScope: () => true,
    useWorkspaceScope: () => live.scope,
    useLiveQuery: () => ({
        data: [
            { id: 'everyday', name: 'Everyday', createdAt: 1, access: 'editor' },
            { id: 'sales', name: 'Sales', createdAt: 2, access: 'editor' },
            { id: 'read', name: 'Read only', createdAt: 3, access: 'reader' },
            ...(live.workspace === null ? [] : [{ id: 'workspace', value: live.workspace }]),
        ],
    }),
}));

const { useDashboardActions } = await import('../../src/screens/dashboard-actions');
const { DashboardScreen } = await import('../../src/screens/dashboard');
const { DashboardsScreen } = await import('../../src/screens/dashboards');
const { dropKeptOff, LAST_SCREEN_KEY } = await import('../../src/shell/last-screen');

const published: DashboardSummary = {
    id: 'db1',
    title: 'Acme sales',
    spaceId: 'everyday',
    ownerUserId: 'u1',
    status: 'published',
    version: 3,
    updatedAt: 1,
    canEdit: true,
    canPublish: false,
    canReturnToDraft: true,
    canUnshare: true,
};
const { canReturnToDraft: _mayReturn, canUnshare: _mayUnshare, ...olderServer } = published;
const draft: DashboardSummary = { ...olderServer, status: 'draft', canPublish: true };

let renderer: ReactTestRenderer | undefined;
beforeEach(() => {
    native.os = 'ios';
    native.focused = true;
    live.workspace = null;
    for (const mock of [native.alert, native.sheet, native.haptic]) {
        mock.mockReset();
    }
});
afterEach(() => act(() => renderer?.unmount()));

const settle = () => act(async () => {});
const texts = (of: ReactTestInstance | undefined) =>
    (of?.findAllByType('Text' as never) ?? []).map((text) => text.props.children as unknown);
const byId = (testID: string) => renderer!.root.findAll((node) => node.props.testID === testID)[0];

/** The screen's part this hook draws, over a fake reader. */
function screen(dashboard: DashboardSummary, over: Partial<DashboardReader> = {}) {
    const state = { dashboard: { dashboard }, unreadable: false, refused: null } as unknown as DashboardReadState;
    const reader = {
        state: () => state,
        ask: vi.fn(async () => ({ status: 'ready' as const, dashboard, others: 3, withoutData: 0 })),
        gain: vi.fn(async () => ({ others: 3, withoutData: 1 })),
        act: vi.fn(async () => ({ status: 'done' as const })),
        ...over,
    } as unknown as DashboardReader;
    let own: ReturnType<typeof useDashboardActions> | undefined;
    const Part = () => {
        own = useDashboardActions(reader, state);
        return h('Part', null, own.publish, own.toast, sheets.share?.body as ReactNode);
    };
    act(() => {
        renderer = create(h(Part));
    });
    return {
        reader,
        menu: () => own!.menu,
        labels: () => own!.menu?.menu?.actions.map((action) => action.label) ?? null,
        choose: async (name: string) => {
            act(() => own!.menu!.menu!.onAction(name));
            await settle();
        },
        publish: async () => {
            act(() => (byId('dashboard-publish')!.props.onPress as () => void)());
            await settle();
        },
    };
}

/** What iOS's action sheet was opened with, and a tap on one of its buttons. */
const sheet = () => {
    const [options, pick] = native.sheet.mock.lastCall as [Record<string, unknown>, (index: number) => void];
    return { options, pick };
};

describe('what the screen offers', () => {
    it('is only what the server says the person may do', () => {
        expect(screen(published).labels()).toEqual(['Return to draft', 'Unshare from Everyday']);
        expect(byId('dashboard-publish')).toBeUndefined();
        const own = screen(draft);
        expect(own.menu()).toBeNull();
        expect(byId('dashboard-publish')!.props.label).toBe('Publish');
        // 44 pt drawn, 48 to touch.
        expect(byId('dashboard-publish')!.props.hitSlop).toEqual({ top: 2, bottom: 2 });
    });

    it('is nothing from an older server, or on a draft the person may not publish', () => {
        expect(screen(olderServer).menu()).toBeNull();
        expect(byId('dashboard-publish')).toBeUndefined();
        screen({ ...draft, canPublish: false });
        expect(byId('dashboard-publish')).toBeUndefined();
    });
});

describe('the confirmation', () => {
    it('says who loses access in iOS’s action sheet; Cancel does nothing', async () => {
        const own = screen(published);
        await own.choose('dashboard-unshare');
        expect(sheet().options).toEqual({
            title: 'Unshare from Everyday?',
            message: '3 other people in Everyday will no longer see it. It moves to your own list with its versions.',
            options: ['Unshare', 'Cancel'],
            cancelButtonIndex: 1,
            destructiveButtonIndex: [],
        });
        act(() => sheet().pick(1));
        await settle();
        expect(own.reader.act).not.toHaveBeenCalled();
        act(() => sheet().pick(0));
        await settle();
        expect(own.reader.act).toHaveBeenCalledWith('unshare', 3, undefined);
        expect(native.haptic).toHaveBeenCalledWith('success');
        expect(texts(byId('undo-toast'))).toEqual(['Unshared. It’s in your own list now.']);
    });

    it('says it in Android’s alert, with its action and Cancel, and Back cancels', async () => {
        native.os = 'android';
        const own = screen(published);
        await own.choose('dashboard-draft');
        const [title, message, buttons, options] = native.alert.mock.lastCall!;
        expect([title, message]).toEqual([
            'Return to draft?',
            '3 other people in Everyday will no longer see it. It stays in Everyday, and you can publish it again.',
        ]);
        expect(buttons).toMatchObject([
            { text: 'Cancel', style: 'cancel' },
            { text: 'Return to draft', style: 'default' },
        ]);
        expect(options).toEqual({ cancelable: true });
        act(() => (buttons as { onPress: () => void }[])[1]!.onPress());
        await settle();
        expect(own.reader.act).toHaveBeenCalledWith('draft', 3, undefined);
    });

    it('says to who doesn’t have metrics that they can’t publish or share it again', async () => {
        const own = screen({ ...published, needsMetrics: true });
        const metrics = 'until an admin turns on metrics for you.';
        await own.choose('dashboard-draft');
        expect(sheet().options.message).toBe(
            `3 other people in Everyday will no longer see it. It uses metrics, so you can’t publish it again ${metrics}`,
        );
        act(() => sheet().pick(1));
        await settle();
        await own.choose('dashboard-unshare');
        expect(sheet().options.message).toBe(
            `3 other people in Everyday will no longer see it. It moves to your own list with its versions. It uses metrics, so you can’t share it to a Space again ${metrics}`,
        );
    });

    it('says who will see a draft once published, and how many can’t read all of it, when that is known', async () => {
        await screen(draft, {
            ask: async () => ({ status: 'ready', dashboard: draft, others: 3, withoutData: 1 }),
        }).publish();
        expect(sheet().options.message).toBe(
            '3 other people in Everyday will see it. 1 of them can’t read all of its data.',
        );
        await screen(draft, {
            ask: async () => ({ status: 'ready', dashboard: draft, others: 1, withoutData: 1 }),
        }).publish();
        expect(sheet().options.message).toBe(
            '1 other person in Everyday will see it. They can’t read all of its data, so they see no figures in those parts.',
        );
        await screen(draft, {
            ask: async () => ({ status: 'ready', dashboard: draft, others: 3, withoutData: 'no_access' }),
        }).publish();
        expect(sheet().options.message).toBe(
            '3 other people in Everyday will see it. You can’t see all its data yourself, so we can’t say who else can.',
        );
        await screen(draft, {
            ask: async () => ({ status: 'ready', dashboard: draft, others: 3, withoutData: 'shared_area' }),
        }).publish();
        expect(sheet().options.message).toBe(
            '3 other people in Everyday will see it. Some of its data is in a socio’s shared area, so we can’t say who else can read it.',
        );
        await screen(draft, {
            ask: async () => ({ status: 'ready', dashboard: draft, others: null, withoutData: 0 }),
        }).publish();
        expect(sheet().options).toMatchObject({
            title: 'Publish this dashboard?',
            message: 'People in Everyday will see it.',
            options: ['Publish', 'Cancel'],
        });
        const personal = { ...draft, spaceId: null };
        await screen(personal, {
            ask: async () => ({ status: 'ready', dashboard: personal, others: 0, withoutData: 0 }),
        }).publish();
        expect(sheet().options.message).toBe('Only you will see it. It isn’t in a Space.');
    });

    it('isn’t shown offline, over a dashboard that changed, or once the person is elsewhere', async () => {
        const error = new DashboardSourceError('offline', 'No answer.');
        await screen(published, { ask: async () => ({ status: 'failed', error }) }).choose('dashboard-draft');
        expect(texts(byId('undo-toast'))).toEqual([
            'Couldn’t reach the server. Check your connection, then try again.',
        ]);
        expect(native.haptic).toHaveBeenCalledWith('error');
        await screen(published, { ask: async () => ({ status: 'changed' }) }).choose('dashboard-draft');
        expect(texts(byId('undo-toast'))).toEqual([
            'Someone changed this dashboard since you opened it. Look at it again, then try again.',
        ]);
        native.focused = false;
        await screen(published).choose('dashboard-draft');
        expect(native.sheet).not.toHaveBeenCalled();
    });
});

describe('sharing to a Space', () => {
    const own: DashboardSummary = { ...olderServer, spaceId: null, canShare: true };
    const choose = async (id: string) => {
        act(() => (byId(`dashboard-share-space-${id}`)!.props.onPress as () => void)());
        await settle();
    };

    it('picks among the Spaces the person edits, says who gains access, and shares', async () => {
        const part = screen(own);
        expect(part.labels()).toEqual(['Share to a Space…']);
        await part.choose('dashboard-share');
        expect(byId('dashboard-share-space-read')).toBeUndefined();
        expect(byId('dashboard-share-save')!.props.disabled).toBe(true);
        await choose('sales');
        expect(part.reader.gain).toHaveBeenCalledWith('sales');
        expect(texts(renderer!.root)).toContain(
            '3 other people in Sales will see it. 1 of them can’t read all of its data. They see no figures in the parts they can’t read.',
        );
        act(() => (byId('dashboard-share-save')!.props.onPress as () => void)());
        await settle();
        expect(part.reader.act).toHaveBeenCalledWith('share', 3, 'sales');
        expect(byId('dashboard-share-save')).toBeUndefined();
        expect(texts(byId('undo-toast'))).toEqual(['Shared to Sales.']);
    });

    it('counts nobody for a draft, and lists the checks that stop a published one', async () => {
        const part = screen({ ...own, status: 'draft' });
        await part.choose('dashboard-share');
        await choose('sales');
        expect(part.reader.gain).not.toHaveBeenCalled();
        expect(texts(renderer!.root)).toContain(
            'Nobody else sees it yet. It’s a draft, so people in Sales see it only once you publish it.',
        );
        const checks = [{ name: 'match', label: 'Payouts match', status: 'unknown' as const, at: 1 }];
        const code = DASHBOARD_ROUTE_CODES.checksFailing;
        const error = new DashboardSourceError('refused', 'x', 409, code, checks);
        const stopped = screen(own, { act: async () => ({ status: 'failed', error }) });
        await stopped.choose('dashboard-share');
        await choose('sales');
        act(() => (byId('dashboard-share-save')!.props.onPress as () => void)());
        await settle();
        expect(byId('dashboard-not-published')!.props.children).toMatch(/^Not shared\./);
        expect(texts(byId('dashboard-block-failing'))).toContain('Payouts match');
    });
});

describe('a screen that goes to another dashboard', () => {
    it('leaves nothing of the first one: no question, no action, no toast', async () => {
        const make = (id: string) => {
            const dashboard = { ...published, id };
            const state = {
                dashboard: { dashboard },
                definition: { title: id, blocks: {}, layout: { rows: [] } },
                params: {},
                asked: null,
                run: null,
                error: null,
                refused: null,
                open: {},
                details: {},
                running: true,
            };
            const waiting: ((asked: unknown) => void)[] = [];
            const reader = {
                state: () => state,
                subscribe: () => () => {},
                open: async () => {},
                close: () => {},
                ask: () => new Promise((resolve) => waiting.push(resolve)),
                act: vi.fn(async () => ({ status: 'done' })),
            };
            readers.set(id, reader);
            return { reader, answer: () => waiting.shift()!({ status: 'ready', dashboard, others: 3 }) };
        };
        const [a, b] = [make('a'), make('b')];
        live.scope = {
            fetch: vi.fn(),
            pages: { dashboards: null },
            scheduler: { onAnswered: () => () => {} },
        };
        const at = (id: string) =>
            h(DashboardScreen, { route: { params: { id } } } as unknown as Parameters<typeof DashboardScreen>[0]);
        const unshare = () => act(() => bar.right[0]!.menu!.onAction('dashboard-unshare'));
        await act(async () => {
            renderer = create(at('a'));
        });
        // Counted for the first, once the second shows.
        unshare();
        await act(async () => renderer!.update(at('b')));
        a.answer();
        await settle();
        expect(native.sheet).not.toHaveBeenCalled();
        expect(byId('undo-toast')).toBeUndefined();
        // Asked about the second, answered once the first shows again.
        unshare();
        b.answer();
        await settle();
        expect(native.sheet).toHaveBeenCalledTimes(1);
        await act(async () => renderer!.update(at('a')));
        act(() => sheet().pick(0));
        await settle();
        expect(b.reader.act).not.toHaveBeenCalled();
    });
});

describe('a refused publish', () => {
    it('lists the checks to fix with their figures, until the next try', async () => {
        const checks = [
            { name: 'match', label: 'Payouts match', status: 'fail' as const, at: 1, rows: 5, unmatched: 2 },
        ];
        const code = DASHBOARD_ROUTE_CODES.checksFailing;
        const error = new DashboardSourceError('refused', 'x', 409, code, checks);
        const own = screen(draft, { act: async () => ({ status: 'failed', error }) });
        await own.publish();
        act(() => sheet().pick(0));
        await settle();
        expect(byId('dashboard-not-published')!.props.children).toMatch(/^Not published\./);
        expect(texts(byId('dashboard-block-failing'))).toEqual([
            'Checks to fix',
            'Payouts match',
            'Failed. 5 rows checked, 2 unmatched.',
        ]);
        expect(byId('undo-toast')).toBeUndefined();
        await own.publish();
        expect(byId('dashboard-not-published')).toBeUndefined();
    });
});

describe('a dashboard lost while it shows', () => {
    it('leaves no title, in the bar or for a screen reader, and is no longer the last screen', async () => {
        const kept = { dashboard: { dashboard: published }, params: {}, asked: null, run: null, open: {}, details: {} };
        const definition = { title: published.title, blocks: {}, layout: { rows: [] } };
        const open = { ...kept, definition, error: null, refused: null, running: false, unreadable: false };
        const error = new DashboardSourceError('refused', 'x', 404, DASHBOARD_ROUTE_CODES.notFound);
        const lost = { ...open, dashboard: null, definition: null, error, refused: error };
        let state: object = { ...open, dashboard: null, definition: null };
        const listeners = new Set<() => void>();
        readers.set('db1', {
            state: () => state,
            subscribe: (listener: () => void) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
            open: async () => {},
            close: () => {},
        });
        live.scope = {
            fetch: vi.fn(),
            pages: { dashboards: null },
            scheduler: { onAnswered: () => () => {} },
        };
        await act(async () => {
            renderer = create(
                h(DashboardScreen, { route: { params: { id: 'db1' } } } as unknown as Parameters<
                    typeof DashboardScreen
                >[0]),
            );
        });
        // A start onto it is timed by its own first frame, once its copy is drawn.
        expect(timed.frames.at(-1)).toEqual(['Dashboard', false]);
        act(() => {
            state = open;
            listeners.forEach((listener) => listener());
        });
        expect(timed.frames.at(-1)).toEqual(['Dashboard', true]);
        expect(bar.title).toBe('Acme sales');
        // What the server says of it comes to the screen, for someone without metrics too.
        const { dashboard: _, ...rest } = open;
        act(() => {
            const notes = { unrecorded: [{ label: 'Open orders', since: '2020-11-30', blocks: [] }] };
            const own = { ...published, status: 'draft', needsMetrics: true, notes };
            state = {
                ...rest,
                dashboard: { ...kept.dashboard, dashboard: { ...kept.dashboard.dashboard, ...own } },
                error,
            };
            listeners.forEach((listener) => listener());
        });
        expect(byId('dashboard-draft')!.props.children).toBe(
            'Draft: only you can see it. It uses metrics, so you can’t publish it until an admin turns on metrics for you.',
        );
        expect(JSON.stringify(renderer!.toJSON())).toContain('The nightly history of Open orders stopped on');
        expect(last.screen).toBe('Dashboard/db1');
        act(() => {
            state = lost;
            listeners.forEach((listener) => listener());
        });
        expect(byId('dashboard-refused')).toBeDefined();
        expect(bar).toEqual({ title: 'Dashboards', right: [] });
        expect(last.screen).toBe('Dashboards');
        expect(JSON.stringify(renderer!.toJSON())).not.toContain('Acme sales');
    });
});

describe('with Dashboards off in the workspace', () => {
    const refusal = JSON.stringify({ error: 'x', code: DASHBOARD_ROUTE_CODES.flagsUnavailable });
    const stored = () => {
        const copies = createDashboardCopies();
        copies.hear({ kind: 'stored-list', rows: [published], readAt: 1 }, 0);
        return copies;
    };

    it.each([
        ['the list', () => h(DashboardsScreen)],
        [
            'a dashboard',
            () =>
                h(DashboardScreen, { route: { params: { id: 'db1' } } } as unknown as Parameters<
                    typeof DashboardScreen
                >[0]),
        ],
    ])('%s says it isn’t available, and the server’s refusal clears what the phone kept', async (_, element) => {
        const copies = stored();
        const fetch = vi.fn(async () => new Response(refusal, { status: 404 }));
        live.scope = { fetch, pages: { dashboards: copies }, scheduler: { onAnswered: () => () => {} } };
        live.workspace = { flags: { on: [] } };
        await act(async () => {
            renderer = create(element());
        });
        expect(byId('dashboards-off')!.findByType('EmptyState' as never).props.headline).toBe(
            'This page isn’t available',
        );
        expect(byId('dashboards-screen')).toBeUndefined();
        expect(byId('dashboard-screen')).toBeUndefined();
        expect(JSON.stringify(renderer!.toJSON())).not.toContain('Acme sales');
        await expect.poll(() => copies.known().list?.rows).toBeNull();
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('keeps what the phone has while the server can’t be reached', async () => {
        const copies = stored();
        const fetch = vi.fn(() => Promise.reject(new TypeError('Network request failed')));
        live.scope = { fetch, pages: { dashboards: copies }, scheduler: { onAnswered: () => () => {} } };
        live.workspace = { flags: { on: [] } };
        await act(async () => {
            renderer = create(h(DashboardsScreen));
        });
        await expect.poll(() => fetch.mock.calls.length).toBe(1);
        expect(byId('dashboards-off')).toBeDefined();
        expect(copies.known().list?.rows).toHaveLength(1);
    });

    it('opens Home on the next start, from the list and from a dashboard', () => {
        const start = (kept: string, on: { dashboards: boolean; erden: boolean }) => {
            const values = new Map([[LAST_SCREEN_KEY, kept]]);
            const viewState = {
                get: (key: string) => values.get(key),
                set: (key: string, value: string) => void values.set(key, value),
            };
            return [dropKeptOff(viewState, on), values.get(LAST_SCREEN_KEY)];
        };
        const off = { dashboards: false, erden: true };
        expect(start('Dashboards', off)).toEqual(['dashboards', 'Home']);
        expect(start('Dashboard/db1', off)).toEqual(['dashboards', 'Home']);
        expect(start('Erden', off)).toEqual([null, 'Erden']);
        expect(start('Media', off)).toEqual([null, 'Media']);
        expect(start('Dashboard/db1', { dashboards: true, erden: false })).toEqual([null, 'Dashboard/db1']);
    });
});

describe('the list under the screen', () => {
    it('moves a dashboard to where an action left it', async () => {
        const list: DashboardListResponse = { schema: 1, dashboards: [published] };
        const copies = createDashboardCopies();
        live.scope = {
            fetch: () => Promise.resolve(new Response(JSON.stringify(list))),
            pages: { dashboards: copies },
            scheduler: { onAnswered: () => () => {} },
        };
        await act(async () => {
            renderer = create(h(DashboardsScreen));
        });
        await expect.poll(() => byId('dashboards-group-space')).toBeDefined();
        const dashboard = { ...draft, version: draft.version + 1, spaceId: null, definition: {} };
        const copy = { dashboard: { dashboard } as DashboardResponse } as StoredDashboard;
        act(() => void copies.hearDashboard(copy, copies.ask()));
        expect(byId('dashboards-group-space')).toBeUndefined();
        expect(byId('dashboards-group-personal')!.findByType('ListRow' as never).props.subtitle).toBe('Draft');
    });

    /** The list over a server that can go away; `answered` is the scheduler hearing any answer. */
    async function openList({ online, status = 200 }: { online: boolean; status?: number }) {
        const copies = createDashboardCopies();
        copies.hear({ kind: 'stored-list', rows: [], readAt: Date.UTC(2026, 11, 2, 15) }, 0);
        const listeners = new Set<() => void>();
        const server = { online, reads: 0, status, held: undefined as Promise<void> | undefined };
        live.scope = {
            fetch: async () => {
                server.reads += 1;
                await server.held;
                if (!server.online) {
                    throw new TypeError('Network request failed');
                }
                return new Response(JSON.stringify({ schema: 1, dashboards: [published] }), { status: server.status });
            },
            pages: { dashboards: copies },
            scheduler: {
                onAnswered: (listener: () => void) => {
                    listeners.add(listener);
                    return () => listeners.delete(listener);
                },
            },
        };
        said.lines = [];
        await act(async () => {
            renderer = create(h(DashboardsScreen));
        });
        const answered = () => act(async () => listeners.forEach((listener) => listener()));
        return { server, answered, listeners };
    }

    it.each(['ios', 'android'] as const)('reads again by itself once the server answers (%s)', async (os) => {
        native.os = os;
        const { server, answered } = await openList({ online: false });
        await expect.poll(() => byId('dashboards-offline')).toBeDefined();
        const offline = byId('dashboards-offline')!.props.children as string;
        expect(offline).toMatch(/^Offline\. Updated Dec 2, .*\.$/u);
        expect(said.lines).toEqual([offline]);
        server.online = true;
        await answered();
        await expect.poll(() => byId('dashboards-updated')).toBeDefined();
        expect(byId('dashboards-offline')).toBeUndefined();
        expect(byId('dashboards-updated')!.props.children).toMatch(/^Updated /u);
        expect(byId('dashboards-group-space')).toBeDefined();
        // The new time is not said, and no live region says it either.
        expect(said.lines).toEqual([offline]);
        expect(byId('dashboards-updated')!.props.accessibilityLiveRegion).toBeUndefined();
        const { reads } = server;
        await answered();
        expect(server.reads).toBe(reads);
    });

    it('catches up after any failure its line calls offline', async () => {
        const { server, answered } = await openList({ online: true, status: 429 });
        await expect.poll(() => byId('dashboards-offline')).toBeDefined();
        server.status = 200;
        await answered();
        await expect.poll(() => byId('dashboards-updated')).toBeDefined();
        expect(byId('dashboards-offline')).toBeUndefined();
    });

    it('shares one read between catching up and a pull to refresh', async () => {
        const { server, answered } = await openList({ online: false });
        await expect.poll(() => byId('dashboards-offline')).toBeDefined();
        server.online = true;
        let release = () => {};
        server.held = new Promise<void>((resolve) => (release = resolve));
        await answered();
        expect(server.reads).toBe(2);
        let pulled: Promise<unknown> | undefined;
        await act(async () => void (pulled = pull.refresh()));
        await act(async () => {
            release();
            await pulled;
        });
        expect(server.reads).toBe(2);
        expect(byId('dashboards-updated')).toBeDefined();
    });

    it('says offline once while its reads keep failing', async () => {
        const { server, answered } = await openList({ online: false });
        await expect.poll(() => byId('dashboards-offline')).toBeDefined();
        await answered();
        await expect.poll(() => server.reads).toBe(2);
        expect(byId('dashboards-offline')).toBeDefined();
        expect(said.lines).toHaveLength(1);
    });

    it('does not read under another screen', async () => {
        native.focused = false;
        const { listeners } = await openList({ online: false });
        expect(listeners.size).toBe(0);
    });
});

describe('an open dashboard', () => {
    it('tells a screen reader once that its figures are offline, over tries that fail again', async () => {
        const run = { at: Date.UTC(2026, 11, 2, 15), version: 3, blocks: {}, params: {} };
        const settled = {
            ...{ dashboard: { dashboard: published }, params: {}, asked: null, run, open: {}, details: {} },
            definition: { title: published.title, blocks: {}, layout: { rows: [] } },
            ...{ error: null, refused: null, running: false, reading: false, pulls: 0, unreadable: false },
        };
        let state: object = settled;
        const listeners = new Set<() => void>();
        readers.set('db1', {
            state: () => state,
            subscribe: (listener: () => void) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
            open: async () => {},
            close: () => {},
        });
        live.scope = {
            fetch: vi.fn(),
            pages: { dashboards: null },
            scheduler: { onAnswered: () => () => {} },
        };
        const show = (next: object) =>
            act(() => {
                state = { ...settled, ...next };
                listeners.forEach((listener) => listener());
            });
        said.lines = [];
        await act(async () => {
            renderer = create(h(DashboardScreen, { route: { params: { id: 'db1' } } } as never));
        });
        expect(said.lines).toEqual([]);
        const error = new DashboardSourceError('offline', 'x');
        show({ error });
        const line = byId('dashboard-offline')!.props.children as string;
        expect(said.lines).toEqual([line]);
        show({ reading: true });
        show({ reading: true, running: true });
        show({ error });
        expect(said.lines).toEqual([line]);
        // Answered, with a new time: not said. The next outage is.
        show({ run: { ...run, at: run.at + 3_600_000 } });
        expect(said.lines).toHaveLength(1);
        show({ error, run: { ...run, at: run.at + 3_600_000 } });
        expect(said.lines).toHaveLength(2);
    });

    it.each([true, false])('catches up when the server answers, only if it is behind (%s)', async (behind) => {
        const listeners = new Set<() => void>();
        const state = { dashboard: null, definition: null, params: {}, asked: null, run: null, open: {}, details: {} };
        const catchUp = vi.fn(async () => false);
        const shown = { ...state, unreadable: false, refused: null, error: null, running: false };
        readers.set('db1', {
            state: () => shown,
            subscribe: () => () => {},
            open: async () => {},
            close: () => {},
            behind: () => behind,
            outage: () => 0,
            catchUp,
        });
        live.scope = {
            pages: { dashboards: createDashboardCopies() },
            scheduler: {
                onAnswered: (listener: () => void) => {
                    listeners.add(listener);
                    return () => listeners.delete(listener);
                },
            },
        };
        await act(async () => {
            renderer = create(h(DashboardScreen, { route: { params: { id: 'db1' } } } as never));
        });
        await act(async () => listeners.forEach((listener) => listener()));
        expect(catchUp).toHaveBeenCalledTimes(behind ? 1 : 0);
    });
});
