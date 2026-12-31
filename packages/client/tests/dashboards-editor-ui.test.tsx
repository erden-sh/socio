// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { DashboardResponse } from '@socio/shared/dashboards/api';
import { DASHBOARD_LIMITS } from '@socio/shared/dashboards/definition';
import { salesDashboard } from '@socio/shared/dashboards/definition-fixtures';
import type { WorkspaceState } from '@socio/shared/types';

import type { CodeEditorProps } from '../src/modules/dashboards/code-editor';
import { DashboardEditor } from '../src/modules/dashboards/DashboardEditor';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// The dashboard editor (CB-452): text typed while a new dashboard is being
// created can't be lost when the editor opens on the new dashboard's route.

// Monaco needs a real browser: a stand-in with its contract (it keeps the text
// it starts with, and tells each change). Without `matchMedia`, as jsdom is,
// the editor is the plain text box.
const code = vi.hoisted(() => ({ props: undefined as unknown, mounts: 0 }));
vi.mock('../src/modules/dashboards/CodeEditor.client', async () => {
    const { useEffect, useState } = await import('react');
    return {
        default: function CodeStandIn(props: CodeEditorProps) {
            code.props = props;
            const [text, setText] = useState(props.value);
            useEffect(() => void code.mounts++, []);
            return (
                <textarea
                    data-testid="code"
                    aria-label={props.label}
                    aria-describedby={props.describedBy}
                    readOnly={props.readOnly}
                    value={text}
                    onChange={(e) => {
                        setText(e.target.value);
                        props.onChange(e.target.value);
                    }}
                />
            );
        },
    };
});
const codeProps = () => code.props as CodeEditorProps;
/** A screen: `fine` with room and a mouse, else a phone. */
const screen = (fine: boolean) =>
    vi.stubGlobal('matchMedia', () => ({ matches: fine, addEventListener() {}, removeEventListener() {} }));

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

const show = (id?: string) => {
    const router = createMemoryRouter([{ path: '*', element: <DashboardEditor {...(id ? { id } : {})} /> }]);
    act(() =>
        root.render(
            <ShellContext.Provider value={shell}>
                <RouterProvider router={router} />
            </ShellContext.Provider>,
        ),
    );
};
const codeBox = () => document.querySelector<HTMLTextAreaElement>('[data-testid="code"]');
const press = (words: string) =>
    act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === words)!.click());

it('keeps the plain text box on a phone', async () => {
    screen(false);
    show();
    await until(() => !!document.querySelector('[data-slot="dashboard-json"]'), 'the text box');
    expect(codeBox()).toBeNull();
});

it('gives the code editor the server’s problems in the reader’s words, and its keys', async () => {
    screen(true);
    const problem = { path: '$.blocks.kpis', message: 'Broken.', code: 'blocks_max', params: { max: 40 } };
    vi.stubGlobal('fetch', async () => Response.json({ problems: [problem] }));
    show();
    await until(() => !!codeBox(), 'the code editor');
    expect(document.querySelector('[data-slot="dashboard-json"]')).toBeNull();
    expect(codeBox()!.getAttribute('aria-label')).toBe('Definition (JSON)');
    expect(document.getElementById(codeProps().describedBy)!.textContent).toContain('Tab leaves the editor');
    await press('Check');
    await until(() => !!codeProps().problems, 'the problems');
    expect(codeProps().problems).toEqual([problem]);
    const words = codeProps().say(problem);
    expect(words).toBe('Use at most 40 blocks.');
    expect(document.querySelector('[data-slot="dashboard-problems"]')!.textContent).toContain(words);
});

it.each([
    ['the plain text box', false],
    ['the code editor', true],
])(
    'checks only when asked, and keeps the text and the last problems when a check is refused, in %s',
    async (_, fine) => {
        screen(fine);
        const max = DASHBOARD_LIMITS.validationsPerMinute;
        const limit = `Too many dashboard checks: at most ${max} a minute. Wait a minute, then try again.`;
        const refusal = { error: limit, code: 'dataspace.query_rate_limited', params: { max } };
        const answers = [
            Response.json({ ok: false, problems: [{ path: '$.title', message: 'Broken.' }] }),
            Response.json(refusal, { status: 429 }),
            Response.json({ ok: true, problems: [] }),
            Response.json(refusal, { status: 429 }),
        ];
        const asked: string[] = [];
        vi.stubGlobal('fetch', async (input: string) => {
            asked.push(input);
            return answers.shift()!;
        });
        show();
        const box = () => codeBox() ?? document.querySelector<HTMLTextAreaElement>('[data-slot="dashboard-json"]');
        await until(() => !!box() && !!codeBox() === fine, 'the editor');
        const type = (text: string) =>
            act(async () => {
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box()!, text);
                box()!.dispatchEvent(new Event('input', { bubbles: true }));
            });
        // However long someone types, nothing is asked: no limit is met by typing.
        for (let i = 0; i <= max * 2; i++) {
            await type(`{"title":"Sales ${i}"}`);
        }
        expect(asked).toEqual([]);
        const text = `{"title":"Sales ${max * 2}"}`;
        const problems = () => document.querySelector('[data-slot="dashboard-problems"]')?.textContent;
        const alert = () => document.querySelector('[role="alert"]')?.textContent;
        await press('Check');
        await until(() => !!problems()?.includes('Broken.'), 'the problem');
        await press('Check');
        await until(() => alert() === limit, 'the limit');
        expect(problems()).toContain('Broken.');
        expect(box()!.value).toBe(text);
        expect(box()!.readOnly).toBe(false);
        // "No problems" was of that check alone: it isn't kept beside one that wasn't made.
        await press('Check');
        await until(() => !!problems() && !alert(), 'no problems');
        expect(problems()).not.toContain('Broken.');
        await press('Check');
        await until(() => alert() === limit, 'the limit again');
        expect(problems()).toBeUndefined();
        expect(asked).toHaveLength(4);
    },
);

it('checks as a save over the dashboard it edits, where its server takes the name, also after a limit', async () => {
    screen(false);
    const problem = { ok: false, problems: [{ path: '$.title', message: 'Broken.' }] };
    const refusal = { error: 'Too many dashboard checks.', code: 'dataspace.query_rate_limited', params: { max: 30 } };
    // A server from before, without metrics and with them, and one that says so.
    for (const says of [{}, { metrics: { names: {}, blocks: {} } }, { checkedAsSaved: true }]) {
        const checks: unknown[] = [];
        const answers = [Response.json(problem), Response.json(refusal, { status: 429 }), Response.json(problem)];
        vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
            if (!input.includes('/validate')) {
                return Response.json({
                    ...created,
                    dashboard: { ...created.dashboard, ...says },
                });
            }
            checks.push(Object.keys(JSON.parse(String(init!.body)) as object));
            return answers.shift()!;
        });
        show('db1');
        await until(() => !!document.querySelector('[data-slot="dashboard-json"]'), 'the editor');
        const problems = () => document.querySelector('[data-slot="dashboard-problems"]')?.textContent;
        const alert = () => document.querySelector('[role="alert"]')?.textContent;
        await press('Check');
        await until(() => !!problems()?.includes('Broken.'), 'the problem');
        await press('Check');
        await until(() => !!alert(), 'the limit');
        expect(problems()).toContain('Broken.');
        await press('Check');
        await until(() => !alert(), 'the next check');
        expect(checks).toEqual(Array(3).fill(Object.keys(says).length ? ['definition', 'dashboard'] : ['definition']));
        act(() => root.unmount());
        root = createRoot(host);
    }
});

it('saves from the version it opened, and opens the code editor anew on someone else’s text', async () => {
    screen(true);
    const theirs = { ...created.dashboard, version: 5, definition: { ...salesDashboard, title: 'Acme by region' } };
    const saves: { baseVersion: number; definition: { title: string } }[] = [];
    vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
            return Response.json({ problems: [{ path: '$.title', message: 'Broken.' }] });
        }
        if (init?.method !== 'PUT') {
            return Response.json(created);
        }
        saves.push(JSON.parse(String(init.body)));
        return Response.json({ error: 'Saved since.', code: 'dashboards.conflict', current: theirs }, { status: 409 });
    });
    show('db1');
    await until(() => !!codeBox(), 'the code editor');
    const mounts = code.mounts;
    await act(async () => codeProps().onChange('{"title":"Mine"}'));
    expect(code.mounts).toBe(mounts);
    await press('Check');
    await until(() => codeProps().problems?.length === 1, 'a problem');
    await press('Save');
    await until(() => !!document.querySelector('[data-slot="dashboard-conflict"]'), 'the conflict');
    expect(saves[0]).toMatchObject({ baseVersion: 1, definition: { title: 'Mine' } });
    await press('Load their version');
    expect(code.mounts).toBe(mounts + 1);
    // The problems were the other text's.
    expect(codeProps().problems).toBeUndefined();
    expect(JSON.parse(codeBox()!.value)).toMatchObject({ title: 'Acme by region' });
    await press('Save');
    await until(() => saves.length === 2, 'the second save');
    expect(saves[1]).toMatchObject({ baseVersion: 5, definition: { title: 'Acme by region' } });
});

it.each([
    ['the plain text box', false],
    ['the code editor', true],
])('asks for the whole definition to edit, and says which checks stopped a save, in %s', async (_, fine) => {
    screen(fine);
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
    show('db1');
    const save = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Save')!;
    await until(() => !!save() && !!codeBox() === fine, 'the editor');
    await act(async () => save().click());
    const failing = () => document.querySelector('[data-slot="dashboard-failing-checks"]');
    await until(() => !!failing(), 'the failing checks');
    expect(failing()!.textContent).toContain('Not saved.');
    expect(failing()!.textContent).toContain('Has a region');
    expect(asked).toEqual(['GET /api/dashboards/db1?form=edit', 'PUT /api/dashboards/db1?form=edit']);
});
