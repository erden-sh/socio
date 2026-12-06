// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
    PLUGIN_QUERY_MAX_BYTES,
    PLUGIN_QUERY_MAX_IN_FLIGHT,
    type PluginLauncherEntry,
} from '@socio/shared/plugins/plugins';
import type { State, WorkspaceState } from '@socio/shared/types';

import { PluginFrame } from '../src/modules/plugins/PluginFrame';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// A plugin page's queries over the bridge (CB-452, step 15c): the host
// takes them only from its own frame's window at the plugin's origin,
// runs at most PLUGIN_QUERY_MAX_IN_FLIGHT at once with unique ids, sends
// each on the person's session, and answers only that window, at that
// origin, while the frame is still there.
declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const ORIGIN = 'https://events.apps.example';
const entry = (patch: Partial<PluginLauncherEntry> = {}): PluginLauncherEntry => ({
    id: 'events',
    name: 'Events',
    description: 'Event docs and invoices.',
    display: 'embed',
    mode: 'service',
    origin: ORIGIN,
    entryPath: '/',
    openAllow: [],
    openAnyHttps: false,
    routes: false,
    query: true,
    ...patch,
});

let host: HTMLDivElement;
let root: Root;
/** The query requests sent, in order, each answered when the test releases it. */
let requests: Array<{ body: unknown; signal?: AbortSignal; release: (status: number, body: unknown) => void }>;
let sent: Array<{ message: Record<string, unknown>; target: string }>;

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    requests = [];
    sent = [];
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const url = new URL(input, 'http://app.test');
        if (url.pathname === '/api/dashboards/plugins/events/query') {
            return new Promise<Response>((resolve) => {
                requests.push({
                    body: JSON.parse(String(init?.body)),
                    signal: init?.signal ?? undefined,
                    release: (status, body) =>
                        resolve(
                            new Response(JSON.stringify(body), {
                                status,
                                headers: { 'Content-Type': 'application/json' },
                            }),
                        ),
                });
            });
        }
        return new Response(JSON.stringify({ url: `${ORIGIN}/launch?code=x` }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const iframe = () => document.querySelector<HTMLIFrameElement>('[data-slot="plugin-iframe"]');

async function mount(plugin = entry()) {
    const workspace = { plugins: [plugin], dots: [], spaces: [] } as unknown as WorkspaceState;
    const shell = { state: { settings: {} } as unknown as State, workspace } as unknown as Shell;
    const router = createMemoryRouter([{ path: '/plugins/:pluginId/*', element: <PluginFrame /> }], {
        initialEntries: [`/plugins/${plugin.id}`],
    });
    act(() =>
        root.render(
            <ShellContext.Provider value={shell}>
                <RouterProvider router={router} />
            </ShellContext.Provider>,
        ),
    );
    await settled();
    const win = iframe()!.contentWindow!;
    vi.spyOn(win, 'postMessage').mockImplementation(((message: unknown, target: string) => {
        sent.push({ message: message as Record<string, unknown>, target });
    }) as typeof win.postMessage);
    return win;
}

const ask = (id: string, body: Record<string, unknown> = { kind: 'spec', spec: { source: { dataset: 'd1' } } }) => ({
    v: 1,
    source: 'socio-plugin',
    type: 'query',
    id,
    body,
});

function fromFrame(data: unknown, patch: { origin?: string; source?: Window | null } = {}) {
    act(() => {
        window.dispatchEvent(
            new MessageEvent('message', {
                data,
                origin: patch.origin ?? ORIGIN,
                source: patch.source === undefined ? iframe()!.contentWindow : patch.source,
            }),
        );
    });
}

const answers = () => sent.filter(({ message }) => message.type === 'result' || message.type === 'error');

it('runs a query on the person’s session and answers the frame at its own origin', async () => {
    await mount();
    fromFrame(ask('q1'));
    await settled();
    expect(requests.map((request) => request.body)).toEqual([{ kind: 'spec', spec: { source: { dataset: 'd1' } } }]);
    await act(async () => requests[0]!.release(200, { rows: [{ values: { total: 3 } }] }));
    await settled();
    expect(answers()).toEqual([
        {
            message: {
                v: 1,
                source: 'socio-host',
                type: 'result',
                id: 'q1',
                result: { rows: [{ values: { total: 3 } }] },
            },
            target: ORIGIN,
        },
    ]);
});

it('passes the workspace’s refusal on, status, code and English', async () => {
    await mount();
    fromFrame(ask('q1'));
    await settled();
    await act(async () =>
        requests[0]!.release(404, { error: 'Dataset not found.', code: 'dataspace.dataset_not_found' }),
    );
    await settled();
    expect(answers().map(({ message }) => message)).toEqual([
        {
            v: 1,
            source: 'socio-host',
            type: 'error',
            id: 'q1',
            status: 404,
            code: 'dataspace.dataset_not_found',
            error: 'Dataset not found.',
        },
    ]);
});

it('takes a query only from its own frame’s window at the plugin’s origin', async () => {
    await mount();
    fromFrame(ask('q1'), { origin: 'https://evil.example' });
    fromFrame(ask('q2'), { source: window });
    fromFrame(ask('q3'), { source: null });
    // Not a query: a bad id, extra keys, a body that isn't an object.
    fromFrame(ask('bad id'));
    fromFrame({ ...ask('q4'), extra: 1 });
    fromFrame({ ...ask('q5'), body: 'SELECT 1' });
    await settled();
    expect(requests).toEqual([]);
    expect(answers()).toEqual([]);
});

it('drops a body over the size limit without sending it', async () => {
    await mount();
    fromFrame(ask('big', { kind: 'spec', spec: { filler: 'x'.repeat(PLUGIN_QUERY_MAX_BYTES) } }));
    await settled();
    expect(requests).toEqual([]);
});

it('runs at most PLUGIN_QUERY_MAX_IN_FLIGHT at once, refuses a duplicate id, and takes more as they finish', async () => {
    await mount();
    for (let i = 0; i < PLUGIN_QUERY_MAX_IN_FLIGHT; i++) {
        fromFrame(ask(`q${i}`));
    }
    fromFrame(ask('q0'));
    fromFrame(ask('extra'));
    await settled();
    expect(requests).toHaveLength(PLUGIN_QUERY_MAX_IN_FLIGHT);
    expect(answers().map(({ message }) => [message.id, message.status, message.code])).toEqual([
        ['q0', 409, 'bridge.query_duplicate_id'],
        ['extra', 429, 'bridge.query_busy'],
    ]);
    await act(async () => requests[0]!.release(200, {}));
    await settled();
    fromFrame(ask('q0'));
    await settled();
    expect(requests).toHaveLength(PLUGIN_QUERY_MAX_IN_FLIGHT + 1);
});

it('answers a plugin without bridge.query with a refusal, and sends nothing', async () => {
    await mount(entry({ query: false }));
    fromFrame(ask('q1'));
    await settled();
    expect(requests).toEqual([]);
    expect(answers().map(({ message }) => [message.status, message.code])).toEqual([
        [403, 'plugins.query_not_declared'],
    ]);
});

it('ends a frame’s queries with it: no answer reaches a later frame, whose ids are its own', async () => {
    const first = await mount();
    fromFrame(ask('q1'));
    await settled();
    expect(requests[0]!.signal?.aborted).toBe(false);
    act(() => root.unmount());
    expect(requests[0]!.signal?.aborted).toBe(true);
    root = createRoot(host);
    const second = await mount();
    expect(second).not.toBe(first);
    // The same id in the new frame is a new query, not a duplicate.
    fromFrame(ask('q1'));
    await settled();
    expect(requests).toHaveLength(2);
    await act(async () => requests[0]!.release(200, { from: 'first' }));
    await act(async () => requests[1]!.release(200, { from: 'second' }));
    await settled();
    expect(answers().map(({ message }) => message.result)).toEqual([{ from: 'second' }]);
});

it('ends the frame’s queries when the plugin refuses the embed and its iframe goes', async () => {
    await mount();
    fromFrame(ask('q1'));
    await settled();
    expect(requests[0]!.signal?.aborted).toBe(false);
    fromFrame({ v: 1, source: 'socio-plugin', type: 'embed-refused' });
    await settled();
    expect(iframe()).toBeNull();
    expect(requests[0]!.signal?.aborted).toBe(true);
    await act(async () => requests[0]!.release(200, { late: true }));
    await settled();
    expect(answers()).toEqual([]);
});
