// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { DatasetPluginSharing } from '@socio/shared/plugins/plugin-query';

import { PluginSharing } from '../src/modules/dataspace/PluginSharing';

// "Share with a plugin" (CB-452, step 15b): the person's own grants of a
// dataset to plugins' pages, shared and stopped from the dataset's page;
// hidden while there is nothing to share it with and nothing shared.
declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let sharing: DatasetPluginSharing;
let calls: Array<{ method: string; path: string }>;
let refuse: { status: number; body: unknown } | undefined;
let root: Root;
let host: HTMLElement;

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    calls = [];
    refuse = undefined;
    sharing = {
        plugins: [
            { id: 'charts', name: 'Charts' },
            { id: 'maps', name: 'Maps' },
        ],
        grants: [{ id: 'g1', pluginId: 'old', name: 'Old reports', createdAt: 1, available: false }],
    };
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const url = new URL(input, 'http://app.test');
        const method = init?.method ?? 'GET';
        calls.push({ method, path: url.pathname });
        if (method !== 'GET' && refuse) {
            return new Response(JSON.stringify(refuse.body), {
                status: refuse.status,
                headers: { 'Content-Type': 'application/json' },
            });
        }
        const plugin = decodeURIComponent(url.pathname.split('/plugins/')[1] ?? '');
        if (method === 'PUT') {
            sharing = {
                ...sharing,
                grants: [
                    ...sharing.grants,
                    { id: 'g2', pluginId: plugin, name: 'Charts', createdAt: 2, available: true },
                ],
            };
        } else if (method === 'DELETE') {
            sharing = { ...sharing, grants: sharing.grants.filter((grant) => grant.pluginId !== plugin) };
        }
        return new Response(JSON.stringify(sharing), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});

async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 100; i++) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${document.body.textContent}`);
}

const buttons = () => [...host.querySelectorAll('button')];
const button = (text: string) => buttons().find((item) => item.textContent?.includes(text))!;
const choose = (value: string) => {
    const select = host.querySelector<HTMLSelectElement>('[data-slot="dataset-plugin-choice"]')!;
    act(() => {
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    });
};

it('shares with a plugin the person may use, and stops sharing, from the dataset’s page', async () => {
    act(() => root.render(<PluginSharing datasetId="d 1" />));
    await until(() => !!host.querySelector('[data-slot="dataset-plugins"]'), 'the card');
    expect(calls).toEqual([{ method: 'GET', path: '/api/data/datasets/d%201/plugins' }]);
    // A grant to a plugin that is off now says so.
    expect(host.textContent).toContain('Old reports');
    expect(host.textContent).toContain('Off for now');
    // Only plugins not shared with yet are offered.
    const options = [...host.querySelectorAll('option')].map((option) => option.textContent);
    expect(options).toEqual(['Choose an extension', 'Charts', 'Maps']);
    expect(button('Share').disabled).toBe(true);
    choose('charts');
    await act(async () => button('Share').click());
    await until(() => calls.some((call) => call.method === 'PUT'), 'the share');
    expect(calls.at(-1)).toEqual({ method: 'PUT', path: '/api/data/datasets/d%201/plugins/charts' });
    await until(() => !!buttons().find((item) => item.textContent === 'Stop sharing with Charts'), 'the grant');
    expect([...host.querySelectorAll('option')].map((option) => option.textContent)).toEqual([
        'Choose an extension',
        'Maps',
    ]);

    await act(async () => button('Stop sharing with Old reports').click());
    await until(() => !host.textContent?.includes('Old reports'), 'the revoke');
    expect(calls.at(-1)).toEqual({ method: 'DELETE', path: '/api/data/datasets/d%201/plugins/old' });
});

it('keeps the sharing as it was when the server refuses', async () => {
    refuse = {
        status: 404,
        body: { error: 'That plugin isn’t available to you.', code: 'dataspace.plugin_unavailable' },
    };
    act(() => root.render(<PluginSharing datasetId="d1" />));
    await until(() => !!host.querySelector('[data-slot="dataset-plugin-choice"]'), 'the menu');
    choose('maps');
    await act(async () => button('Share').click());
    await until(() => calls.some((call) => call.method === 'PUT'), 'the share');
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(buttons().filter((item) => item.textContent?.startsWith('Stop sharing'))).toHaveLength(1);
});

it('shows nothing while there is nothing to share with and nothing shared', async () => {
    sharing = { plugins: [], grants: [] };
    act(() => root.render(<PluginSharing datasetId="d1" />));
    await until(() => calls.length === 1, 'the read');
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(host.querySelector('[data-slot="dataset-plugins"]')).toBeNull();
});
