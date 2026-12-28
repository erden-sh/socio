// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { DashboardResponse } from '@socio/shared/dashboards/api';
import { salesDashboard } from '@socio/shared/dashboards/definition-fixtures';
import type { WorkspaceState } from '@socio/shared/types';

import { DashboardEditor } from '../src/modules/dashboards/DashboardEditor';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// The dashboard editor (CB-452): text typed while a new dashboard is being
// created can't be lost when the editor opens on the new dashboard's route.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

const shell = {
    workspace: {
        user: { id: 'u-ada', name: 'Ada', role: 'admin' },
        flags: { on: ['dashboards'] },
        spaces: [],
        dots: [],
    } as unknown as WorkspaceState,
} as unknown as Shell;

const created: DashboardResponse = {
    schema: 1,
    dashboard: {
        id: 'db1',
        title: 'Acme sales',
        spaceId: null,
        ownerUserId: 'u-ada',
        status: 'draft',
        version: 1,
        updatedAt: 1,
        canEdit: true,
        canPublish: true,
        definition: salesDashboard,
    },
    state: null,
};

let host: HTMLDivElement;
let root: Root;
let release: () => void;

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Element.prototype.scrollIntoView ??= () => {};
    Element.prototype.hasPointerCapture ??= () => false;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        if ((init?.method ?? 'GET') === 'POST' && new URL(input, 'http://app.test').pathname === '/api/dashboards') {
            await new Promise<void>((resolve) => (release = resolve));
        }
        return Response.json(created);
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
});

async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 200; i++) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${document.body.textContent}`);
}

it('keeps the text read-only while a new dashboard is created', async () => {
    const router = createMemoryRouter(
        [
            { path: '/dashboards/new', element: <DashboardEditor /> },
            { path: '/dashboards/:id/edit', element: <DashboardEditor id="db1" /> },
        ],
        { initialEntries: ['/dashboards/new'] },
    );
    act(() =>
        root.render(
            <ShellContext.Provider value={shell}>
                <RouterProvider router={router} />
            </ShellContext.Provider>,
        ),
    );
    const json = () => document.querySelector<HTMLTextAreaElement>('[data-slot="dashboard-json"]')!;
    await until(() => !!json(), 'the editor');
    expect(json().readOnly).toBe(false);
    const create = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Create')!;
    await act(async () => create.click());
    await until(() => typeof release === 'function', 'the create request');
    // Nothing typed now can be lost when the editor opens on the new dashboard.
    expect(json().readOnly).toBe(true);
    await act(async () => release());
    await until(() => router.state.location.pathname === '/dashboards/db1/edit', 'the new route');
    await until(() => !!json() && !json().readOnly, 'the editor again');
});

it('asks for the whole definition to edit, and says which checks stopped a save', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        asked.push(`${init?.method ?? 'GET'} ${input}`);
        return init?.method === 'PUT'
            ? Response.json(
                  {
                      error: 'These checks must pass first: Has a region.',
                      code: 'dashboards.checks_failing',
                      checks: [
                          { name: 'region', label: 'Has a region', status: 'fail', rows: 12, unmatched: 3, at: 1 },
                      ],
                  },
                  { status: 409 },
              )
            : Response.json(created);
    });
    const router = createMemoryRouter([{ path: '/dashboards/:id/edit', element: <DashboardEditor id="db1" /> }], {
        initialEntries: ['/dashboards/db1/edit'],
    });
    act(() =>
        root.render(
            <ShellContext.Provider value={shell}>
                <RouterProvider router={router} />
            </ShellContext.Provider>,
        ),
    );
    const save = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Save')!;
    await until(() => !!save(), 'the editor');
    await act(async () => save().click());
    const failing = () => document.querySelector('[data-slot="dashboard-failing-checks"]');
    await until(() => !!failing(), 'the failing checks');
    expect(failing()!.textContent).toContain('Not saved.');
    expect(failing()!.textContent).toContain('Has a region');
    expect(asked).toEqual(['GET /api/dashboards/db1?form=edit', 'PUT /api/dashboards/db1?form=edit']);
});
