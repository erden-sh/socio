// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
    PLUGIN_DATASET_COOLDOWN_MS,
    PLUGIN_DATASET_NEED_MAX,
    type PluginLauncherEntry,
} from '@socio/shared/plugins/plugins';
import type { State, WorkspaceState } from '@socio/shared/types';

import { DATASET_PICKER_ARM_MS } from '../src/modules/plugins/DatasetPickerDialog';
import { PluginFrame } from '../src/modules/plugins/PluginFrame';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// A plugin page's `request-dataset` (CB-452, step 15f): the workspace draws
// the picker outside the frame, lists only what the person may share, shares
// nothing until they pick and press Share (armed after half a second), keeps
// one picker per frame with a cooldown after a cancel, and answers only the
// frame's own window at its origin.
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
    openAnyHttps: true,
    routes: false,
    query: true,
    ...patch,
});

let host: HTMLDivElement;
let root: Root;
let sent: Array<{ message: Record<string, unknown>; target: string }>;
let calls: Array<{ method: string; path: string }>;
let shareStatus: number;
let opened: string[];

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    sent = [];
    calls = [];
    opened = [];
    shareStatus = 200;
    vi.spyOn(window, 'open').mockImplementation(((url: string) => {
        opened.push(url);
        return null;
    }) as typeof window.open);
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const url = new URL(input, 'http://app.test');
        const method = init?.method ?? 'GET';
        calls.push({ method, path: url.pathname });
        if (url.pathname === '/api/data/plugins/events/shareable-datasets') {
            return Response.json({
                datasets: [
                    { id: 'ds-ledger', name: 'Ledger' },
                    { id: 'ds-notes', name: 'Notes' },
                ],
            });
        }
        if (url.pathname.startsWith('/api/data/datasets/') && method === 'PUT') {
            return shareStatus === 200
                ? Response.json({ plugins: [], grants: [] })
                : Response.json(
                      { error: 'That plugin isn’t available to you.', code: 'dataspace.plugin_unavailable' },
                      {
                          status: shareStatus,
                      },
                  );
        }
        return Response.json({ url: `${ORIGIN}/launch?code=x` });
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const armed = () => act(() => new Promise((resolve) => setTimeout(resolve, DATASET_PICKER_ARM_MS + 50)));
const iframe = () => document.querySelector<HTMLIFrameElement>('[data-slot="plugin-iframe"]');
const slot = (name: string) => document.querySelector<HTMLElement>(`[data-slot="${name}"]`);
const button = (name: string) =>
    document.querySelector<HTMLButtonElement>(
        `[data-slot="plugin-dataset-${name}"], [data-part="plugin-dataset-${name}"]`,
    );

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

const ask = (id: string, need?: string) => ({
    v: 1,
    source: 'socio-plugin',
    type: 'request-dataset',
    id,
    ...(need === undefined ? {} : { need }),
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

const answers = () => sent.filter(({ message }) => message.type === 'dataset' || message.type === 'dataset-refused');
const refusal = (id: string, code: string) => ({
    message: { v: 1, source: 'socio-host', type: 'dataset-refused', id, code, error: expect.any(String) },
    target: ORIGIN,
});

function pick(id: string) {
    const radio = document.querySelector<HTMLInputElement>(`input[type="radio"][value="${id}"]`)!;
    act(() => radio.click());
}

it('draws the picker outside the frame and shares only the dataset the person picks', async () => {
    await mount();
    fromFrame(ask('d1', 'Charts <b>read</b> the dataset you pick.'));
    await settled();
    const picker = slot('plugin-dataset-picker')!;
    expect(picker).not.toBeNull();
    expect(slot('plugin-frame')!.contains(picker)).toBe(false);
    expect(picker.textContent).toContain('Share a dataset with Events?');
    // The need is plain text, never markup.
    expect(slot('plugin-dataset-need')!.textContent).toBe('Charts <b>read</b> the dataset you pick.');
    expect(slot('plugin-dataset-need')!.querySelector('b')).toBeNull();
    // Only the person's shareable datasets, from the narrow route.
    expect(calls.filter((call) => call.path.includes('shareable'))).toEqual([
        { method: 'GET', path: '/api/data/plugins/events/shareable-datasets' },
    ]);
    expect([...picker.querySelectorAll('label')].map((label) => label.textContent)).toEqual(['Ledger', 'Notes']);
    // Cancel has the focus; Share is off until armed and a dataset is picked.
    expect(document.activeElement).toBe(button('cancel'));
    expect(button('share')!.disabled).toBe(true);
    pick('ds-notes');
    expect(button('share')!.disabled).toBe(true);
    act(() => button('share')!.click());
    await settled();
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
    await armed();
    expect(button('share')!.disabled).toBe(false);
    act(() => button('share')!.click());
    await settled();
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([
        { method: 'PUT', path: '/api/data/datasets/ds-notes/plugins/events' },
    ]);
    expect(answers()).toEqual([
        {
            message: {
                v: 1,
                source: 'socio-host',
                type: 'dataset',
                id: 'd1',
                dataset: { id: 'ds-notes', name: 'Notes' },
            },
            target: ORIGIN,
        },
    ]);
    expect(slot('plugin-dataset-picker')).toBeNull();
    // Sharing starts no cooldown: the plugin may ask again at once.
    fromFrame(ask('d2'));
    await settled();
    expect(slot('plugin-dataset-picker')).not.toBeNull();
});

it('answers a cancel, shares nothing, and refuses a new ask during the cooldown', async () => {
    await mount();
    fromFrame(ask('d1'));
    await settled();
    act(() => button('cancel')!.click());
    await settled();
    expect(slot('plugin-dataset-picker')).toBeNull();
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
    expect(answers()).toEqual([refusal('d1', 'bridge.dataset_canceled')]);
    fromFrame(ask('d2'));
    await settled();
    expect(slot('plugin-dataset-picker')).toBeNull();
    expect(answers().at(-1)).toEqual(refusal('d2', 'bridge.dataset_cooldown'));
    // Once the cooldown is over, the plugin may ask again.
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + PLUGIN_DATASET_COOLDOWN_MS + 1);
    fromFrame(ask('d3'));
    await settled();
    expect(slot('plugin-dataset-picker')).not.toBeNull();
});

it('keeps one picker per frame, never with the link confirmation', async () => {
    await mount();
    fromFrame(ask('d1'));
    await settled();
    fromFrame(ask('d2'));
    expect(answers()).toEqual([refusal('d2', 'bridge.dataset_busy')]);
    // A link meanwhile is dropped: no second dialog over the picker.
    fromFrame({ v: 1, source: 'socio-plugin', type: 'open', url: 'https://docs.example.com/a.pdf' });
    await settled();
    expect(slot('plugin-open-link')).toBeNull();
    act(() => button('cancel')!.click());
    await settled();
    // And a request while the link confirmation shows is refused too.
    fromFrame({ v: 1, source: 'socio-plugin', type: 'open', url: 'https://docs.example.com/b.pdf' });
    await settled();
    expect(slot('plugin-open-link')).not.toBeNull();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + PLUGIN_DATASET_COOLDOWN_MS + 1);
    fromFrame(ask('d3'));
    expect(answers().at(-1)).toEqual(refusal('d3', 'bridge.dataset_busy'));
    expect(slot('plugin-dataset-picker')).toBeNull();
});

it('refuses a plugin without bridge.query and drops a message from elsewhere or out of shape', async () => {
    await mount(entry({ query: false }));
    fromFrame(ask('d1'));
    expect(answers()).toEqual([refusal('d1', 'plugins.query_not_declared')]);
    await settled();
    expect(slot('plugin-dataset-picker')).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    sent = [];
    await mount();
    fromFrame(ask('d2'), { origin: 'https://evil.example' });
    fromFrame(ask('d3'), { source: window });
    fromFrame(ask('d4', 'x'.repeat(PLUGIN_DATASET_NEED_MAX + 1)));
    fromFrame(ask('d5', 'two\nlines'));
    fromFrame({ ...ask('d6'), extra: 1 });
    await settled();
    expect(slot('plugin-dataset-picker')).toBeNull();
    expect(answers()).toEqual([]);
});

it('keeps the picker open with the error when the share is refused', async () => {
    shareStatus = 404;
    await mount();
    fromFrame(ask('d1'));
    await settled();
    pick('ds-ledger');
    await armed();
    act(() => button('share')!.click());
    await settled();
    expect(slot('plugin-dataset-picker')!.querySelector('[role="alert"]')).not.toBeNull();
    expect(answers()).toEqual([]);
    act(() => button('cancel')!.click());
    await settled();
    expect(answers()).toEqual([refusal('d1', 'bridge.dataset_canceled')]);
});

it('closes the picker without an answer when the plugin refuses the embed', async () => {
    await mount();
    fromFrame(ask('d1'));
    await settled();
    expect(slot('plugin-dataset-picker')).not.toBeNull();
    fromFrame({ v: 1, source: 'socio-plugin', type: 'embed-refused' });
    await settled();
    expect(slot('plugin-dataset-picker')).toBeNull();
    expect(answers()).toEqual([]);
});
