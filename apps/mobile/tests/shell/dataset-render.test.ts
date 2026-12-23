import { createElement as h, type ReactNode, useEffect, useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AuthedFetch } from '../../src/net/authed-fetch';
import { createPagesStore, type PagesStore } from '../../src/sync/page-store';
import { syncSetup } from '../sync/helpers';

// A dataset's screen, rendered (src/screens/dataset.tsx), for a link that names no Space (F8):
// the real screen over a real cache.db and Space items store, against a fake server for the
// dataset's detail (`GET /api/data/datasets/:id`), a Space's items and the Private group. React
// Native's views and the app's primitives are host elements with their props; the words are
// en-US's; the live queries read the store's collections as they change.

vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return { View: host('View') };
});

vi.mock('@react-navigation/native', async () => {
    const react = await import('react');
    return {
        useFocusEffect: (effect: () => undefined | (() => void)) => react.useEffect(effect, [effect]),
        useNavigation: () => ({ dispatch: () => {}, canGoBack: () => true, goBack: () => {} }),
    };
});

vi.mock('../../src/i18n/use-t', async () => {
    const { en } = await import('../helpers/words');
    return { useSay: () => en };
});

/** The bar's title, as the screen last set it. */
const bar = { title: '' };
vi.mock('../../src/navigation/native-bar', () => ({
    useNativeBar: (options: { title: string }) => {
        bar.title = options.title;
    },
}));
vi.mock('../../src/navigation/tabs', () => ({ datasetViewAction: (params: unknown) => params }));
vi.mock('../../src/platform/cold-start', () => ({ useFirstFrameWithData: () => {} }));

vi.mock('../../src/ui', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        AppSymbol: host('AppSymbol'),
        Screen: host('Screen'),
        Text: host('Text'),
        ToneTile: host('ToneTile'),
        // The refresh control is the run itself: a test pulls the screen down by calling it.
        usePullToRefresh: (run: () => Promise<unknown>) => ({ run }),
    };
});
vi.mock('../../src/ui/empty-state', () => ({
    EmptyState: (props: Record<string, unknown>): ReactNode => h('EmptyState', props),
    useWayBack: () => null,
}));
vi.mock('../../src/screens/module-icons', () => ({ MODULE_ICONS: new Proxy({}, { get: () => 'icon' }) }));
vi.mock('../../src/screens/shell-parts', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        ListRow: host('ListRow'),
        PageIntro: host('PageIntro'),
        Section: host('Section'),
        StatusBanners: host('StatusBanners'),
    };
});
// A table's views: never answered here (the dataset's place is what these tests read).
vi.mock('../../src/sync/view-reader', () => ({ readViewList: () => new Promise(() => {}) }));
vi.mock('../../src/sync/view-source', () => ({ createLiveViewSource: () => ({}) }));

/** A list the screen's live queries read: `toArray`, and a change to tell. */
interface Rows {
    readonly toArray: readonly unknown[];
    subscribeChanges(listener: () => void, options?: { includeInitialState?: boolean }): { unsubscribe(): void };
}

/** The workspace's Spaces, as `/api/workspace` lists them: a test takes one away. */
const spaces = (() => {
    let rows: unknown[] = [];
    const listeners = new Set<() => void>();
    return {
        get toArray() {
            return rows;
        },
        subscribeChanges(listener: () => void) {
            listeners.add(listener);
            return { unsubscribe: () => listeners.delete(listener) };
        },
        set(next: unknown[]) {
            rows = next;
            for (const listener of listeners) {
                listener();
            }
        },
    };
})();
const shell: Rows = { toArray: [], subscribeChanges: () => ({ unsubscribe: () => {} }) };

const live = { scope: null as unknown, collections: { spaces, shell } };
vi.mock('../../src/live', () => ({
    useWorkspaceScope: () => live.scope,
    useCollections: () => live.collections,
    useHasWorkspaceScope: () => true,
    useLiveQuery: ({ query }: { query: Rows }) => {
        const [rows, setRows] = useState(() => query.toArray);
        useEffect(() => {
            setRows(query.toArray);
            // With its initial state, so a removal of a row held before the subscription is told too.
            const subscription = query.subscribeChanges(() => queueMicrotask(() => setRows([...query.toArray])), {
                includeInitialState: true,
            });
            return () => subscription.unsubscribe();
        }, [query]);
        return { data: rows };
    },
}));
vi.mock('../../src/shell/queries', () => ({
    itemsQuery: (collection: Rows) => collection,
    spacesQuery: (collections: { spaces: Rows }) => collections.spaces,
    shellQuery: (collections: { shell: Rows }) => collections.shell,
    shellRows: () => ({ workspace: { flags: { on: ['datasets-in-spaces'] } } }),
}));

const { DatasetScreen } = await import('../../src/screens/dataset');

const json = (body: unknown, status = 200, etag?: string) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json', ...(etag === undefined ? {} : { etag }) },
    });

const item = (title: string) => ({
    kind: 'dataset',
    id: 'ds1',
    parentId: null,
    title,
    position: '000000000000002.ds1',
    version: title.length,
    owner: 'person',
    tables: [{ name: 'tasks', title: 'Tasks', rows: 12, analytical: false }],
});
const detailBody = (sharedSpaceId: string | null, access: string) => ({
    dataset: { id: 'ds1', name: 'Room bookings', sharedSpaceId, spaceParentId: null, access, scratchForDotId: null },
    tables: [
        { name: 'bookings', rowCount: 240, kind: 'transactional', columns: [] },
        { name: 'events', rowCount: 3, kind: 'transactional', columns: [] },
    ],
});
const notFound = () => json({ error: 'Dataset not found.', code: 'dataspace.dataset_not_found' }, 404);

type Setup = Awaited<ReturnType<typeof syncSetup>>;
const open: Setup[] = [];
const rendered: ReactTestRenderer[] = [];
afterEach(async () => {
    for (const renderer of rendered.splice(0)) {
        act(() => renderer.unmount());
    }
    for (const s of open.splice(0)) {
        await s.close().catch(() => {});
    }
    spaces.set([]);
});

/** The fake server, a real store over cache.db, and the screen mounted on a link with no Space. */
async function setup() {
    const s = await syncSetup();
    open.push(s);
    const server = {
        detail: notFound as () => Response,
        /** Space Everyday's items, or its refusal's status. */
        items: [item('Tasks')] as unknown[],
        spaceStatus: 200,
        mine: [] as unknown[],
        tag: 1,
        hold: Promise.resolve(),
        asked: [] as string[],
    };
    const routed: AuthedFetch = async (input, init) => {
        server.asked.push(input);
        if (input.startsWith('/api/data/datasets/')) {
            return server.detail();
        }
        if (input === '/api/spaces/everyday/items') {
            await server.hold;
            return server.spaceStatus === 200
                ? json({ schema: 1, spaceId: 'everyday', items: server.items }, 200, `W/"s${server.tag}"`)
                : json({ error: 'Space not found.' }, server.spaceStatus);
        }
        if (input === '/api/data/private-items') {
            await server.hold;
            return json({ schema: 1, scope: 'private', items: server.mine }, 200, `W/"p${server.tag}"`);
        }
        return s.authed(input, init);
    };
    const store: PagesStore = createPagesStore({
        scopeId: `render-${open.length}`,
        db: s.db,
        fetch: routed,
        signal: s.scope.signal,
        cache: s.cache,
        scheduler: () => null,
        viewState: { get: () => null, set: () => {} },
        outbox: () => null,
    });
    const close = s.close.bind(s);
    s.close = async (options) => {
        await store.close();
        await close(options);
    };
    live.scope = { fetch: routed, signal: s.scope.signal, pages: store };
    const details = () => server.asked.filter((path) => path.startsWith('/api/data/datasets/')).length;
    return { s, server, store, details };
}

const settle = async () => {
    for (let i = 0; i < 8; i += 1) {
        await act(async () => {
            await new Promise((resolve) => setImmediate(resolve));
        });
    }
};

async function mount() {
    let renderer!: ReactTestRenderer;
    await act(async () => {
        renderer = create(h(DatasetScreen, { route: { params: { datasetId: 'ds1' } } } as never));
    });
    rendered.push(renderer);
    const has = (id: string) => renderer.root.findAll((node) => node.props.testID === id).length > 0;
    const intro = () => String(renderer.root.find((node) => node.props.testID === 'dataset-heading').props.subtitle);
    /** Pull the screen down: its refresh control's run. */
    const refresh = async () => {
        const screen = renderer.root.find((node) => (node.type as unknown) === 'Screen');
        await act(async () => {
            await (screen.props.refreshControl as { run: () => Promise<unknown> }).run();
        });
        await settle();
    };
    return { has, intro, refresh };
}

describe('a dataset link with no Space, rendered (F8)', () => {
    it('never says "isn’t here" while its Space’s list answers late after a successful lookup', async () => {
        const { server } = await setup();
        spaces.set([{ id: 'everyday', name: 'Everyday' }]);
        let release = () => {};
        server.hold = new Promise<void>((resolve) => {
            release = resolve;
        });
        server.detail = () => json(detailBody('everyday', 'read'));
        const page = await mount();
        await settle();
        // The list's answer is still out: the server's copy shows, never the missing state.
        expect(page.has('dataset-missing')).toBe(false);
        expect(page.has('dataset-heading')).toBe(true);
        expect(bar.title).toBe('Room bookings');
        expect(page.intro()).toBe('In Everyday · 2 tables');
        release();
        await settle();
        expect(page.has('dataset-missing')).toBe(false);
        expect(bar.title).toBe('Tasks');
    });

    it('follows a dataset held in Private that moved into a Space, through the screen’s own lookup', async () => {
        const { server, store, details } = await setup();
        spaces.set([{ id: 'everyday', name: 'Everyday' }]);
        server.mine = [item('Tasks (Private)')];
        await store.items.private().pull();
        // Elsewhere it moved into Everyday: Private's next answer drops it, the server names the Space.
        server.mine = [];
        server.tag += 1;
        server.detail = () => json(detailBody('everyday', 'read'));
        const page = await mount();
        await settle();
        expect(page.has('dataset-missing')).toBe(false);
        expect(bar.title).toBe('Tasks');
        expect(page.intro()).toBe('In Everyday · 12 rows');
        expect(details()).toBe(1);
    });

    it('draws an owner’s dataset from its detail when its Space’s list refuses them, not a blank screen', async () => {
        const { server } = await setup();
        server.spaceStatus = 404;
        server.detail = () => json(detailBody('everyday', 'owner'));
        const page = await mount();
        await settle();
        expect(page.has('dataset-missing')).toBe(false);
        expect(bar.title).toBe('Room bookings');
        expect(page.intro()).toBe('In a Space you can’t open · 2 tables');
    });

    it('asks again on pull to refresh, Private included, and moves to the Space the server names', async () => {
        const { server, store, details } = await setup();
        spaces.set([{ id: 'everyday', name: 'Everyday' }]);
        server.mine = [item('Tasks (Private)')];
        await store.items.private().pull();
        const page = await mount();
        await settle();
        expect(bar.title).toBe('Tasks (Private)');
        expect(details()).toBe(0);
        server.detail = () => json(detailBody('everyday', 'read'));
        await page.refresh();
        expect(details()).toBe(1);
        expect(bar.title).toBe('Tasks');
        expect(page.intro()).toBe('In Everyday · 12 rows');
    });

    it('says "isn’t here" with no name for a refused detail', async () => {
        await setup();
        const page = await mount();
        await settle();
        expect(page.has('dataset-missing')).toBe(true);
        expect(page.has('dataset-heading')).toBe(false);
        expect(bar.title).toBe('Data');
    });
});

describe('a dataset that goes after it showed (F8, real cache)', () => {
    it('asks the detail again once a successful poll drops it, and says "isn’t here" when it is gone', async () => {
        const { server, store, details } = await setup();
        spaces.set([{ id: 'everyday', name: 'Everyday' }]);
        server.detail = () => json(detailBody('everyday', 'read'));
        const page = await mount();
        await settle();
        expect(bar.title).toBe('Tasks');
        expect(details()).toBe(1);
        // Deleted elsewhere: the Space's next answer drops it, and the detail is a 404.
        server.items = [];
        server.tag += 1;
        server.detail = notFound;
        await act(async () => {
            await store.items.space('everyday').pull();
        });
        await settle();
        expect(details()).toBe(2);
        expect(page.has('dataset-missing')).toBe(true);
        expect(page.has('dataset-heading')).toBe(false);
        // Once per disappearance: nothing more is asked while it stays gone.
        await act(async () => {
            await store.items.space('everyday').pull();
        });
        await settle();
        expect(details()).toBe(2);
    });

    it('moves with it when the detail names another Space after the poll drops it', async () => {
        const { server, store, details } = await setup();
        spaces.set([
            { id: 'everyday', name: 'Everyday' },
            { id: 'ops', name: 'Ops' },
        ]);
        server.detail = () => json(detailBody('everyday', 'read'));
        const page = await mount();
        await settle();
        expect(page.intro()).toBe('In Everyday · 12 rows');
        server.items = [];
        server.tag += 1;
        server.detail = () => json(detailBody('ops', 'owner'));
        await act(async () => {
            await store.items.space('everyday').pull();
        });
        await settle();
        expect(details()).toBe(2);
        // Ops's list isn't served here: the confirmed detail shows, in Ops.
        expect(page.has('dataset-missing')).toBe(false);
        expect(page.intro()).toBe('In Ops · 2 tables');
    });

    it('asks the detail again when its Space leaves the workspace, keeping it only once the server confirms', async () => {
        const { server, details } = await setup();
        spaces.set([{ id: 'everyday', name: 'Everyday' }]);
        server.detail = () => json(detailBody('everyday', 'owner'));
        const page = await mount();
        await settle();
        expect(page.intro()).toBe('In Everyday · 12 rows');
        expect(details()).toBe(1);
        await act(async () => {
            spaces.set([]);
        });
        await settle();
        expect(details()).toBe(2);
        expect(page.has('dataset-missing')).toBe(false);
        expect(page.intro()).toBe('In a Space you can’t open · 12 rows');
        // A detail that now refuses: "isn't here" on the next disappearance's ask.
        server.detail = notFound;
        await page.refresh();
        expect(page.has('dataset-missing')).toBe(true);
    });
});
