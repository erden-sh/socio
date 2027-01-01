// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';

import type { MetricListItem, MetricSummary } from '@socio/shared/metrics/api';
import type { WorkspaceState } from '@socio/shared/types';

import MetricsRoute, { handle } from '../src/modules/dashboards/Metrics.route';
import { ShellContext, type CrumbContext, type Shell } from '../src/shell/shell-context';

import { net } from './helpers/add-block';

// The metrics as a list beside the dashboards: in use or archived, each with
// its figure once it is on the screen.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const booked = { unit: 'money', basis: 'booked', currency: 'USD', minorUnits: true } as const;
const mine: MetricSummary = { ...net, ownerUserId: 'u-ada', canEdit: true, canArchive: true, revision: 5 };
const open: MetricSummary = { ...mine, metric: 'open', label: 'Open orders', kind: 'balance', unit: booked };

let host: HTMLDivElement;
let root: Root;
let sent: Array<{ at: string; query: URLSearchParams; body: unknown }>;
/** What each path answers, by its method. */
let server: Record<string, (query: URLSearchParams) => unknown>;
let flags: string[];
let dots: object[];
let onScreen: Array<(shown: boolean) => void>;

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    [sent, onScreen, flags, dots] = [[], [], ['dashboards', 'metrics'], []];
    server = {
        'GET /api/metrics/data-gone': () => ({ schema: 1, metrics: [] }),
        'POST /api/people/lookup': () => ({
            schema: 1,
            users: { 'u-bob': { name: 'Bob', avatar: null, active: true } },
        }),
    };
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
        const [path = '', query = ''] = url.split('?');
        const at = `${init.method ?? 'GET'} ${path}`;
        const asked = new URLSearchParams(query);
        sent.push({ at, query: asked, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
        const answer = await server[at]?.(asked);
        return answer instanceof Response ? answer : Response.json(answer ?? {});
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    const shown = document.body.textContent;
    act(() => root.unmount());
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    // No text is left with a value nobody filled in.
    expect(shown).not.toContain('{{');
});

const text = () => document.body.textContent ?? '';
async function until(check: () => unknown, what: string) {
    for (let i = 0; i < 300; i++) {
        if (check()) {
            return;
        }
        await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
    }
    throw new Error(`Never came: ${what}\n${text()}`);
}
const show = async (at: string, shows: string) => {
    const router = createMemoryRouter(
        [
            { path: '/dashboards', element: <p>The dashboards</p> },
            { path: '/dashboards/metrics', element: <MetricsRoute /> },
        ],
        { initialEntries: [at] },
    );
    const workspace = { user: { id: 'u-ada' }, spaces: [], dots, flags: { on: flags } };
    act(() =>
        root.render(
            <ShellContext.Provider value={{ workspace: workspace as unknown as WorkspaceState } as unknown as Shell}>
                <RouterProvider router={router} />
            </ShellContext.Provider>,
        ),
    );
    await until(() => text().includes(shows), shows);
    return router;
};
const button = (name: string) => [...document.querySelectorAll('button')].find((one) => one.textContent === name);
const type = (words: string) =>
    act(async () => {
        const input = host.querySelector('input')!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, words);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
const click = (name: string) => act(async () => button(name)!.click());

it('lists the metrics without waiting for a figure, and asks only for those on the screen', async () => {
    vi.stubGlobal(
        'IntersectionObserver',
        class {
            constructor(told: (entries: Array<{ isIntersecting: boolean }>) => void) {
                onScreen.push((isIntersecting) => told([{ isIntersecting }]));
            }
            observe() {}
            disconnect() {}
        },
    );
    const many = Array.from({ length: 20 }, (_, i): MetricListItem => ({
        ...net,
        metric: `m${i}`,
        label: `Metric ${i}`,
    }));
    many[1] = { ...open, metric: 'm1', label: 'Metric 1' };
    many[2] = { ...net, metric: 'm2', label: 'Metric 2', canTakeOver: true };
    server['GET /api/metrics'] = () => ({ schema: 1, metrics: many, next: 'x' });
    many.forEach((metric, i) => {
        server[`POST /api/metrics/m${i}/query`] = () => ({ metric, value: 100_00 + i * 100, range: null, at: 1 });
    });
    await show('/dashboards/metrics', 'Metric 19');
    expect(sent.filter(({ at }) => at.endsWith('/query'))).toEqual([]);
    expect(text()).toContain('Its owner has left or can’t read its data.');
    act(() => onScreen.slice(0, 2).forEach((tell) => tell(true)));
    await until(() => text().includes('$101'), 'the figures on the screen');
    expect(sent.filter(({ at }) => at.endsWith('/query')).map(({ at }) => at)).toEqual([
        'POST /api/metrics/m0/query',
        'POST /api/metrics/m1/query',
    ]);
    const values = [...host.querySelectorAll('.add-block-value')].map((one) => one.textContent);
    expect(values).toEqual(['$100', '$101now']);
    expect(host.querySelector('a[href="/metrics/m0"]')).not.toBeNull();
    expect(button('Show more')).toBeDefined();
});

it('says of a draft saved again meanwhile what its figure counts', async () => {
    const draft: MetricSummary = { ...mine, status: 'draft', version: 1, meaning: 'Counted in cents.' };
    const unit = { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: false } as const;
    server['GET /api/metrics'] = () => ({ schema: 1, metrics: [draft] });
    server['POST /api/metrics/net/query'] = () => ({
        ...{ metric: { ...draft, unit, meaning: 'Counted in dollars.' }, value: 100, range: null, at: 1 },
    });
    await show('/dashboards/metrics', '$100');
    expect(text()).toContain('Counted in dollars.');
    expect(text()).not.toContain('Counted in cents.');
});

it('asks for the figure of a draft again when the list has a later save of it', async () => {
    const saved = (revision: number, meaning: string): MetricSummary => ({
        ...{ ...mine, status: 'draft', version: 1, revision, meaning },
    });
    let now = saved(5, 'With test orders.');
    server['GET /api/metrics'] = () => ({ schema: 1, metrics: [now] });
    server['POST /api/metrics/net/query'] = () => ({ metric: now, value: now.revision! * 100, range: null, at: 1 });
    const router = await show('/dashboards/metrics', '$5');
    now = saved(6, 'Without test orders.');
    await act(() => router.navigate('/dashboards/metrics?archived='));
    await until(() => text().includes('$6'), 'the figure of the later save');
    expect(text()).toContain('Without test orders.');
});

it('shows what the list says of a published metric now, also to who isn’t its owner', async () => {
    let now: MetricListItem = net;
    server['GET /api/metrics'] = () => ({ schema: 1, metrics: [now] });
    server['POST /api/metrics/net/query'] = () => ({ metric: now, value: 100_00, range: null, at: 1 });
    await show('/dashboards/metrics', '$100');
    // Its owner gives it another name, which leaves its version as it is; a search finds it by that.
    now = { ...net, label: 'Sales after refunds' };
    await type('after refunds');
    await until(() => text().includes('Sales after refunds'), 'its name now');
    await until(() => text().includes('$100'), 'its figure');
});

it('doesn’t say of a search that nothing matches while it is on its way', async () => {
    let answer!: (list: object) => void;
    server['GET /api/metrics'] = (query) =>
        query.get('q') === 'sales'
            ? new Promise((resolve) => (answer = resolve))
            : { schema: 1, metrics: query.has('q') ? [] : [mine] };
    await show('/dashboards/metrics', 'Net sales');
    await type('nothing like it');
    await until(() => text().includes('No metrics match.'), 'that there is none');
    await type('sales');
    expect(text()).not.toContain('No metrics match.');
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
    await until(() => answer, 'the question');
    await act(async () => answer({ schema: 1, metrics: [mine] }));
    await until(() => text().includes('Net sales'), 'the list');
});

it('doesn’t say that nothing matches before the other list is there', async () => {
    let answer!: (list: object) => void;
    server['GET /api/metrics'] = (query) =>
        query.has('archived') ? { schema: 1, metrics: [] } : new Promise((resolve) => (answer = resolve));
    await show('/dashboards/metrics?archived=', 'No archived metrics.');
    await click('Active');
    await until(() => sent.some((one) => one.at === 'GET /api/metrics' && !one.query.has('archived')), 'the question');
    expect(text()).not.toMatch(/No metric|No archived/);
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
    await act(async () => answer({ schema: 1, metrics: [mine] }));
    await until(() => text().includes('Net sales'), 'the list');
});

it('always offers to ask a socio for the next one, with a message that can be sent as it is', async () => {
    const asked = vi.fn();
    window.addEventListener('socio:open-ask', asked);
    onTestFinished(() => window.removeEventListener('socio:open-ask', asked));
    dots = [{ id: 'd1', name: 'Sebas', userId: 'u-ada' }];
    server['GET /api/metrics'] = (query) => ({ schema: 1, metrics: query.has('archived') ? [] : [mine] });
    await show('/dashboards/metrics', 'Net sales');
    await click('Ask a socio for a metric');
    await until(() => asked.mock.calls.length, 'the panel');
    expect(asked.mock.calls[0]![0].detail).toEqual({
        draft: 'I’d like a new metric. Ask me what it should count. ',
    });
    await click('Archived');
    await until(() => text().includes('No archived metrics.'), 'that there are none');
    expect(button('Ask a socio for a metric')).toBeDefined();
});

it('offers it only once where there are no metrics', async () => {
    dots = [{ id: 'd1', name: 'Sebas', userId: 'u-ada' }];
    server['GET /api/metrics'] = () => ({ schema: 1, metrics: [] });
    await show('/dashboards/metrics', 'No metrics you can use yet');
    expect(button('Ask a socio')).toBeDefined();
    expect(button('Ask a socio for a metric')).toBeUndefined();
});

it('doesn’t offer it to who has no socio to ask', async () => {
    server['GET /api/metrics'] = () => ({ schema: 1, metrics: [mine] });
    await show('/dashboards/metrics', 'Net sales');
    expect(button('Ask a socio for a metric')).toBeUndefined();
});

it('shows the archived ones apart, at an address of their own', async () => {
    server['GET /api/metrics'] = (query) => ({ schema: 1, metrics: query.has('archived') ? [] : [mine] });
    const router = await show('/dashboards/metrics', 'Net sales');
    await click('Archived');
    await until(() => text().includes('No archived metrics.'), 'that there are none');
    expect(router.state.location.search).toBe('?archived=');
    expect(Object.fromEntries(sent.at(-1)!.query)).toEqual({ limit: '20', sort: 'label', archived: 'true' });
    expect(button('Archived')!.ariaPressed ?? button('Archived')!.getAttribute('aria-pressed')).toBe('true');
});

it('isn’t there without metrics, and says where it is', async () => {
    flags = ['dashboards'];
    await show('/dashboards/metrics', 'This page isn’t available. The address may be wrong, or it isn’t open to you.');
    expect(sent).toEqual([]);
    expect(handle.crumb!({ t: getI18n().t } as unknown as CrumbContext)).toEqual([
        { label: 'Dashboards', to: '/dashboards' },
        { label: 'Metrics' },
    ]);
});

it('has those whose data was deleted too, for who may clear them up', async () => {
    const gone = { ownerUserId: 'u-ada', revision: 3, version: 1, status: 'published' };
    server['GET /api/metrics'] = (query) => ({ schema: 1, metrics: query.has('archived') ? [] : [mine] });
    server['GET /api/metrics/data-gone'] = () => {
        throw new Error('down');
    };
    await show('/dashboards/metrics', 'Couldn’t load the metrics whose data was deleted.');
    server['GET /api/metrics/data-gone'] = () => ({
        schema: 1,
        metrics: [
            { ...gone, metric: 'open_orders' },
            { ...gone, metric: 'old_sales', archivedAt: 1 },
        ],
    });
    await click('Try again');
    await until(() => text().includes('open_orders'), 'the one in use');
    expect(text()).not.toContain('old_sales');
    expect(host.querySelector('a[href="/metrics/open_orders"]')).not.toBeNull();
    await click('Archived');
    await until(() => text().includes('old_sales'), 'the archived one');
    // It is one, so there isn't none.
    expect(text()).not.toContain('No archived metrics.');
    expect(text()).not.toContain('open_orders');
});
