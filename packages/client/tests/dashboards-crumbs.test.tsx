// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { DashboardResponse } from '@socio/shared/dashboards/api';
import { salesDashboard } from '@socio/shared/dashboards/definition-fixtures';
import type { WorkspaceState } from '@socio/shared/types';

import { handle as pageHandle } from '../src/modules/dashboards/Dashboard.route';
import { DashboardEditor } from '../src/modules/dashboards/DashboardEditor';
import { handle as editHandle } from '../src/modules/dashboards/Editor.route';
import { useCurrentCrumbTitle } from '../src/shell/crumb-title';
import { ShellContext, type CrumbContext, type Shell } from '../src/shell/shell-context';

// The header's crumbs on a dashboard's own routes (socio-212): Home >
// Dashboards > the dashboard's title, never a wrong name while it loads.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

const context = (extra: Partial<CrumbContext> = {}): CrumbContext => ({
    workspace: {} as CrumbContext['workspace'],
    admin: false,
    dot: {} as CrumbContext['dot'],
    params: { id: 'db1' },
    t: getI18n().t,
    data: undefined,
    ...extra,
});

for (const [name, handle] of [
    ['the dashboard', pageHandle],
    ['its editor', editHandle],
] as const) {
    it(`${name}: ends with the dashboard's title, and has none while it loads or for another one`, () => {
        const list = { label: 'Dashboards', to: '/dashboards' };
        expect(handle.crumb!(context())).toEqual([list]);
        expect(handle.crumb!(context({ title: { key: 'db1', title: '' } }))).toEqual([list]);
        expect(handle.crumb!(context({ title: { key: 'other', title: 'Other' } }))).toEqual([list]);
        expect(handle.crumb!(context({ title: { key: 'db1', title: 'Acme sales' } }))).toEqual([
            list,
            { label: 'Acme sales' },
        ]);
    });
}

const answer = (title: string, status: 'draft' | 'published'): DashboardResponse => ({
    schema: 1,
    dashboard: {
        id: 'db1',
        title,
        spaceId: null,
        ownerUserId: 'u-ada',
        status,
        version: 1,
        updatedAt: 1,
        canEdit: true,
        canPublish: true,
        definition: salesDashboard,
    },
    state: null,
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Element.prototype.scrollIntoView ??= () => {};
    Element.prototype.hasPointerCapture ??= () => false;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});

function Probe() {
    const title = useCurrentCrumbTitle();
    return <output data-slot="crumb-probe">{title ? `${title.key}:${title.title}` : ''}</output>;
}

it('the editor publishes a draft dashboard saved title, only once loaded', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal('fetch', async () => {
        await gate;
        return Response.json(answer('Draft sales', 'draft'));
    });
    const shell = {
        workspace: {
            user: { id: 'u-ada', name: 'Ada', role: 'admin' },
            flags: { on: ['dashboards'] },
            spaces: [],
            dots: [],
        },
    } as unknown as Shell & { workspace: WorkspaceState };
    const router = createMemoryRouter(
        [
            {
                path: '/dashboards/:id/edit',
                element: (
                    <>
                        <Probe />
                        <DashboardEditor id="db1" />
                    </>
                ),
            },
        ],
        { initialEntries: ['/dashboards/db1/edit'] },
    );
    act(() =>
        root.render(
            <ShellContext.Provider value={shell}>
                <RouterProvider router={router} />
            </ShellContext.Provider>,
        ),
    );
    const shown = () => document.querySelector('[data-slot="crumb-probe"]')?.textContent;
    expect(shown()).toBe('db1:');
    await act(async () => release());
    for (let i = 0; i < 100 && shown() !== 'db1:Draft sales'; i++) {
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    expect(shown()).toBe('db1:Draft sales');
});
