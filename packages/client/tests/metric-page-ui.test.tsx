// @vitest-environment jsdom
import axe from 'axe-core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n, setI18n } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { toast } from 'sonner';
import { describe, afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';

import { I18nextProvider } from '@socio/i18n/react';
import ROUTES from '@socio/i18n/route-namespaces.json';
import type { MetricSummary } from '@socio/shared/metrics/api';
import type { WorkspaceState } from '@socio/shared/types';

import { pageInstance } from '../src/i18n/page-instance';
import MetricRoute, { handle as metricHandle } from '../src/modules/dashboards/Metric.route';
import { ShellContext, type CrumbContext, type Shell } from '../src/shell/shell-context';

import { net } from './helpers/add-block';
import { rawKeysIn } from './setup/raw-keys';

// A metric by itself: what it is, and for who may, archiving, restoring and
// taking it over.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const booked = { unit: 'money', basis: 'booked', currency: 'USD', minorUnits: true } as const;
const mine: MetricSummary = { ...net, ownerUserId: 'u-ada', canEdit: true, canArchive: true, revision: 5 };
const { canArchive: _, ...rest } = mine;
const archived: MetricSummary = { ...rest, canEdit: false, archivedAt: 1, canRestore: true, revision: 6 };
const open: MetricSummary = { ...mine, metric: 'open', label: 'Open orders', kind: 'balance', unit: booked };
const whole = (metric: MetricSummary, more: object = {}) => ({
    ...{ schema: 1, metric: { ...metric, definition: {}, ...more }, wordings: [] },
    versions: [
        { version: metric.version, status: 'published', savedAt: 1, savedBy: 'u-ada', publishedAt: 1_794_500_000_000 },
    ],
});
const outline = {
    metric: 'net',
    version: 3,
    label: 'Net sales',
    meaning: 'Payments minus refunds.',
    ownerUserId: 'u-bob',
};

let host: HTMLDivElement;
let root: Root;
let sent: Array<{ at: string; query: URLSearchParams; body: unknown }>;
/** What each path answers, by its method. */
let server: Record<string, (query: URLSearchParams) => unknown>;
let flags: string[];

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    [sent, flags] = [[], ['dashboards', 'metrics']];
    server = {
        'GET /api/metrics/net': () => whole(mine),
        'POST /api/metrics/net/query': () => ({
            ...{ metric: mine, value: 10_582_900, at: 1, timeZone: 'UTC' },
            range: { from: '2026-10-02', to: '2026-12-30' },
        }),
        'GET /api/metrics/net/dashboards': () => ({ schema: 1, dashboards: [] }),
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
const show = async (at: string, shows: string, i18n = getI18n()) => {
    const router = createMemoryRouter(
        [
            { path: '/dashboards', element: <p>The dashboards</p> },
            { path: '/dashboards/metrics', element: <p>The list</p> },
            { path: '/metrics/:id', element: <MetricRoute /> },
        ],
        { initialEntries: [at] },
    );
    const workspace = {
        user: { id: 'u-ada' },
        spaces: [{ id: 's1', name: 'Sales team' }],
        dots: [],
        flags: { on: flags },
    };
    act(() =>
        root.render(
            <I18nextProvider i18n={i18n}>
                <ShellContext.Provider
                    value={{ workspace: workspace as unknown as WorkspaceState } as unknown as Shell}
                >
                    <RouterProvider router={router} />
                </ShellContext.Provider>
            </I18nextProvider>,
        ),
    );
    await until(() => text().includes(shows), shows);
    return router;
};
const button = (name: string) => [...document.querySelectorAll('button')].find((one) => one.textContent === name);
const click = (name: string) => act(async () => button(name)!.click());
const posted = (at: string) => sent.filter((one) => one.at === at).map(({ body }) => body);
const refuse = (status: number, code: string, more: object = {}) =>
    Response.json({ error: 'No.', code, ...more }, { status });

it('says what a metric is, whose, and what it is now', async () => {
    await show('/metrics/net', '$105,829');
    expect(text()).toContain('Net sales');
    expect(text()).toContain('Owned by you');
    expect(text()).toContain('Payments minus refunds.');
    expect(text()).toMatch(/For the last 90 days, Oct 2\s–\sDec 30, 2026/);
    expect(text()).toMatch(/Version 3, published Nov \d+, 2026/);
    expect(posted('POST /api/metrics/net/query')).toEqual([
        { version: 3, range: { last_n: { count: 90, unit: 'day' } } },
    ]);
    const { violations } = await axe.run(host, { rules: { region: { enabled: false } } });
    expect(violations.map(({ id }) => id)).toEqual([]);
});

it('archives it once the person agrees, and restores it', async () => {
    server['POST /api/metrics/net/archive'] = () => whole(archived);
    server['POST /api/metrics/net/restore'] = () => whole({ ...mine, revision: 7 });
    await show('/metrics/net', '$105,829');
    await click('Archive…');
    await until(() => text().includes('Archive Net sales?'), 'the question');
    expect(text()).toContain('Dashboards that use it still show it.');
    expect(text()).not.toContain('recorded each night');
    await click('Cancel');
    expect(posted('POST /api/metrics/net/archive')).toEqual([]);
    await click('Archive…');
    await click('Archive');
    await until(() => button('Restore'), 'the way back');
    expect(posted('POST /api/metrics/net/archive')).toEqual([{ baseRevision: 5 }]);
    expect(button('Archive…')).toBeUndefined();
    await click('Restore');
    await until(() => button('Archive…'), 'its page as before');
    expect(posted('POST /api/metrics/net/restore')).toEqual([{ baseRevision: 6 }]);
});

it('names the dashboards that use it, on the page and before archiving', async () => {
    const use = (id: number, more: object = {}) => ({
        ...{ id: `d${id}`, title: `Dashboard ${id}`, status: 'published', spaceId: 's1', version: 3 },
        ...more,
    });
    const own = use(1, { status: 'draft', spaceId: undefined, version: 2 });
    let using = [own, ...[2, 3, 4, 5, 6, 7, 8, 9, 10].map((id) => use(id))];
    server['GET /api/metrics/net/dashboards'] = () => ({ schema: 1, dashboards: using });
    server['POST /api/metrics/net/archive'] = () => {
        using = [];
        return whole(archived);
    };
    await show('/metrics/net', 'Dashboard 8');
    const rows = () => [...host.querySelectorAll('[data-slot="metric-uses"] li')].map((row) => row.textContent);
    expect(rows().slice(0, 2)).toEqual(['Dashboard 1DraftPersonalShows version 2', 'Dashboard 2Sales team']);
    expect(host.querySelector('a[href="/dashboards/d2"]')).not.toBeNull();
    expect(rows()).toHaveLength(8);
    await click('Show all 10');
    expect(rows()).toHaveLength(10);
    await click('Archive…');
    const asked = document.querySelector('[data-slot="metric-archive"]')!;
    expect([...asked.querySelectorAll('li')].map((one) => one.textContent)).toEqual([
        'Dashboard 1',
        'Dashboard 2',
        'Dashboard 3',
    ]);
    expect(asked.textContent).toContain('And 7 more');
    expect(asked.textContent).toContain('Dashboards you can’t see may use it too.');
    await click('Archive');
    // Asked for again with the next answer, as its figure is.
    await until(() => text().includes('None that you can open.'), 'that there are none');
    // The page leaves it to that question.
    expect(text()).not.toContain('Dashboards you can’t see');
});

it('says which dashboards count it as before, where the figures differ', async () => {
    const countedUntil = new Date(new Date().getFullYear(), 11, 31, 12).getTime();
    const use = { id: 'd1', title: 'Shop', status: 'published', spaceId: 's1' };
    server['GET /api/metrics/net/dashboards'] = () => ({
        schema: 1,
        dashboards: [
            { ...use, version: 1, countedUntil },
            { ...use, id: 'd2', version: 2 },
            { ...use, id: 'd3', version: 3 },
        ],
    });
    const rows = () => [...host.querySelectorAll('[data-slot="metric-uses"] li')].map((row) => row.textContent);
    /** With version 1, out at some moment. */
    const out = (publishedAt: number) => {
        const answer = whole(mine);
        const first = { version: 1, status: 'published', savedAt: 1, savedBy: 'u-ada', publishedAt };
        server['GET /api/metrics/net'] = () => ({ ...answer, versions: [...answer.versions, first] });
    };
    const day = (date: number, hour: number) => new Date(new Date().getFullYear(), 11, date, hour).getTime();
    out(day(30, 23));
    await show('/metrics/net', 'Shop');
    expect(rows()).toEqual([
        'ShopSales teamShows version 1, counted the way it was before December 31',
        'ShopSales teamShows version 2',
        'ShopSales team',
    ]);
    act(() => root.render(null));
    // Both on one day: before that day there was no such way.
    out(day(31, 1));
    await show('/metrics/net', 'Shop');
    expect(rows()[0]).toBe('ShopSales teamShows version 1, which counts it differently');
});

describe('when a dashboard still counts it the earlier way', () => {
    const line = () => host.querySelector('[data-slot="counted-earlier"]');
    const use = { status: 'published', spaceId: 's1', version: 1, countedUntil: 1, newest: 3 } as const;
    const gifts = { changes: [{ what: 'leaves_out', how: 'added', names: ['Gift cards'] }] };
    const lists = (...dashboards: object[]) => {
        server['GET /api/metrics/net/dashboards'] = () => ({ schema: 1, dashboards });
    };
    const figure = { metric: mine, value: 10_582_900, at: 1, timeZone: 'UTC' };
    const answer = { ...figure, range: { from: '2026-10-02', to: '2026-12-30' } };
    const asked = () => posted('POST /api/metrics/net/query') as Array<Record<string, unknown>>;
    /** The page's own figure, and what the earlier way's is, asked for after it. */
    const second = (given: () => unknown) => {
        server['POST /api/metrics/net/query'] = () => (asked().at(-1)!.version === 1 ? given() : answer);
    };
    beforeEach(() => second(() => refuse(403, 'metrics.no_data')));

    it('says so under the figure, with a way there', async () => {
        lists(
            { id: 'd0', title: 'A day', version: 3, status: 'published' },
            { ...use, id: 'd1', title: 'Shop', changes: gifts },
        );
        await show('/metrics/net', '$105,829');
        await until(line, 'the line');
        expect(line()!.textContent).toBe('Shop still counts “Gift cards”.');
        expect(line()!.querySelector('a')!.getAttribute('href')).toBe('/dashboards/d1');
        expect(host.querySelector('[data-slot="metric-figure"]')!.contains(line())).toBe(true);
    });

    it('counts the others on the same version, and leaves them out when some are on another', async () => {
        const [one, two, three] = ['One', 'Three', 'Two'].map((title) => ({
            ...use,
            id: title,
            title,
            changes: gifts,
        }));
        lists(one!, two!, three!);
        await show('/metrics/net', '$105,829');
        await until(line, 'the line');
        expect(line()!.textContent).toBe('One still counts “Gift cards”, as do 2 more dashboards.');
        act(() => root.render(null));
        lists(one!, two!);
        await show('/metrics/net', '$105,829');
        await until(line, 'the line');
        expect(line()!.textContent).toBe('One still counts “Gift cards”, as does 1 more dashboard.');
        act(() => root.render(null));
        lists(one!, { ...two!, version: 2 });
        await show('/metrics/net', '$105,829');
        await until(line, 'the line');
        expect(line()!.textContent).toBe('One still counts “Gift cards”.');
    });

    it('says what it comes to the earlier way, for the same dates, once that is read', async () => {
        let give!: (one: object) => void;
        second(() => new Promise<object>((resolve) => (give = resolve)));
        lists({ ...use, id: 'd1', title: 'Shop', changes: gifts });
        await show('/metrics/net', '$105,829');
        await until(() => !!line() && asked().length > 1, 'the words before the amount');
        expect(line()!.textContent).toBe('Shop still counts “Gift cards”.');
        expect(asked()).toHaveLength(2);
        const [first, later] = asked();
        expect(later).toEqual({ ...first, version: 1 });
        await act(async () => give({ ...answer, value: 12_000_000 }));
        await until(() => line()!.textContent!.includes('comes'), 'the amount');
        expect(line()!.textContent).toBe('Shop still counts “Gift cards”. For these dates that comes to $120,000.');
    });

    it('leaves the words alone when that fails, or is of other dates', async () => {
        for (const given of [
            () => refuse(403, 'metrics.no_data'),
            () => ({ ...answer, range: { from: '2026-10-03', to: '2026-12-31' }, value: 1 }),
        ]) {
            sent.length = 0;
            second(given);
            lists({ ...use, id: 'd1', title: 'Shop', changes: gifts });
            await show('/metrics/net', '$105,829');
            await until(() => !!line() && asked().length > 1, 'the words');
            await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
            expect(line()!.textContent).toBe('Shop still counts “Gift cards”.');
            expect(host.textContent).toContain('$105,829');
            act(() => root.render(null));
        }
    });

    it('says nothing beside another version than the one it was told of', async () => {
        lists({ ...use, id: 'd1', title: 'Shop', changes: gifts, newest: 4 });
        await show('/metrics/net', 'which counts it differently');
        expect(line()).toBeNull();
        expect(asked()).toHaveLength(1);
    });

    it('says nothing where none does, or the server doesn’t say what', async () => {
        lists({ ...use, id: 'd1', title: 'Shop' });
        await show('/metrics/net', 'which counts it differently');
        expect(line()).toBeNull();
    });
});

it('says before archiving that its dashboards aren’t known yet, or couldn’t load', async () => {
    let answer!: (response: Response) => void;
    server['GET /api/metrics/net/dashboards'] = () => new Promise((resolve) => (answer = resolve));
    await show('/metrics/net', '$105,829');
    await click('Archive…');
    const asked = () => document.querySelector('[data-slot="metric-archive"]')!;
    const pressed = (name: string) => [...asked().querySelectorAll('button')].find((one) => one.textContent === name)!;
    expect(asked().querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(pressed('Archive').disabled).toBe(true);
    await act(async () => answer(refuse(500, 'x')));
    await until(() => asked().textContent!.includes('Couldn’t load them.'), 'that it failed');
    expect(pressed('Archive').disabled).toBe(false);
    const costs = { id: 'd1', title: 'Costs', status: 'published', spaceId: 's1', version: 3 };
    server['GET /api/metrics/net/dashboards'] = () => ({ schema: 1, dashboards: [costs] });
    await act(async () => pressed('Try again').click());
    await until(() => asked().querySelector('li')?.textContent === 'Costs', 'the dashboard');
    server['GET /api/metrics/net/dashboards'] = () => ({ schema: 1, dashboards: [] });
});

it('says when its dashboards couldn’t load, and asks again', async () => {
    server['GET /api/metrics/net'] = () => ({ schema: 1, outline });
    server['GET /api/metrics/net/dashboards'] = () => refuse(500, 'x');
    await show('/metrics/net', 'Couldn’t load them.');
    server['GET /api/metrics/net/dashboards'] = () => ({
        ...{ schema: 1, dashboards: [{ id: 'd1', title: 'Costs', status: 'published', spaceId: 's1', version: 3 }] },
    });
    await click('Try again');
    await until(() => text().includes('Costs'), 'the dashboard they know it from');
});

it('says what archiving means for a level, whose figure is of now', async () => {
    server['GET /api/metrics/open'] = () => whole(open);
    server['GET /api/metrics/open/dashboards'] = () => ({ schema: 1, dashboards: [] });
    server['POST /api/metrics/open/query'] = () => ({
        metric: open,
        value: 4_197_000,
        range: null,
        timeZone: 'UTC',
        at: 1,
    });
    await show('/metrics/open', '$41,970');
    expect(text()).toContain('Now');
    expect(posted('POST /api/metrics/open/query')).toEqual([{ version: 3 }]);
    await click('Archive…');
    expect(text()).toContain('recorded each night only while a published dashboard or ratio uses it');
});

it('shows it as it is now when someone changed it, and why it can’t come back', async () => {
    server['POST /api/metrics/net/archive'] = () => {
        server['GET /api/metrics/net'] = () => whole({ ...archived, label: 'Net sales, renamed' });
        return refuse(409, 'metrics.conflict');
    };
    // As the server answers: whose problem it is, and the other one's name.
    const problem = { code: 'same_formula', path: '$', message: 'x', params: { name: 'other' }, metric: 'net' };
    server['POST /api/metrics/net/restore'] = () => refuse(400, 'metrics.invalid', { problems: [problem] });
    await show('/metrics/net', '$105,829');
    await click('Archive…');
    await click('Archive');
    await until(() => text().includes('Net sales, renamed'), 'what it is now');
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    await click('Restore');
    await until(() => text().includes('Nothing was changed:'), 'the reason');
    expect(text()).toContain('Net sales, renamed counts the same as the metric “other”');
    expect(button('Restore')!.disabled).toBe(false);
    // One they can't see isn't named.
    const hidden = { code: 'same_formula_hidden', path: '$', message: 'x', metric: 'net' };
    server['POST /api/metrics/net/restore'] = () => refuse(400, 'metrics.invalid', { problems: [hidden] });
    await click('Restore');
    await until(() => text().includes('Net sales, renamed counts the same as another published metric'), 'the reason');
});

/** The answer about a draft that was saved as `metric` says, with its figure. */
const comparing = (metric: MetricSummary, value: number, more: object = {}) => ({
    schema: 1,
    comparison: {
        ...{ of: `mark ${metric.revision}`, revision: metric.revision, problems: [], losesDashboards: [], at: 88 },
        draft: {
            ...{ version: metric.draftVersion, label: metric.label, meaning: metric.meaning, unit: metric.unit },
            figure: { value },
        },
        range: { from: '2026-10-02', to: '2026-12-30' },
        ...more,
    },
});

it('never shows a draft’s figure beside another definition, or in another unit', async () => {
    const draft = (revision: number, meaning: string, minorUnits: boolean): MetricSummary => ({
        ...{ ...mine, status: 'draft', version: 1, draftVersion: 1, revision, meaning },
        unit: { unit: 'money', basis: 'collected', currency: 'USD', minorUnits },
    });
    let now = draft(1, 'Counted in cents.', true);
    const page = () => whole(now, { definition: { meaning: now.meaning } });
    server['GET /api/metrics/net'] = page;
    // An agent of theirs saves the draft again between the two answers.
    server['POST /api/metrics/net/draft/compare'] = () => {
        now = draft(2, 'Counted in dollars.', false);
        return comparing(now, 100);
    };
    await show('/metrics/net', 'Counted in dollars.');
    await until(() => text().includes('$100'), 'its figure');
    expect(text()).not.toContain('Counted in cents.');
    // And once more while the page is open: it is told when the person discards it.
    server['POST /api/metrics/net/draft/compare'] = () => comparing(now, 250);
    server['POST /api/metrics/net/discard'] = () => {
        now = draft(3, 'Without test orders.', false);
        return refuse(409, 'metrics.conflict');
    };
    await click('Discard…');
    await click('Discard draft');
    await until(() => text().includes('Without test orders.'), 'what it is now');
    await until(() => text().includes('$250'), 'the figure of that');
    expect(text()).not.toContain('$100');
    // Asked for once per definition, and the page read again only when it changed.
    expect(posted('POST /api/metrics/net/draft/compare')).toHaveLength(3);
    expect(posted('POST /api/metrics/net/query')).toEqual([]);
    expect(sent.filter((one) => one.at === 'GET /api/metrics/net')).toHaveLength(3);
});

it('asks for its figure again with every answer about it, though the definition reads the same', async () => {
    const saved = (revision: number, minorUnits: boolean): MetricSummary => ({
        ...{ ...mine, status: 'draft', version: 1, draftVersion: 1, revision },
        unit: { unit: 'money', basis: 'collected', currency: 'USD', minorUnits },
    });
    let now = saved(1, true);
    server['GET /api/metrics/net'] = () => whole(now);
    server['POST /api/metrics/net/draft/compare'] = () => comparing(now, 100);
    await show('/metrics/net', '$1');
    // The column is in dollars since, and the same definition was saved again.
    server['POST /api/metrics/net/discard'] = () => {
        now = saved(2, false);
        return refuse(409, 'metrics.conflict');
    };
    await click('Discard…');
    await click('Discard draft');
    await until(() => text().includes('$100'), 'the figure in dollars');
});

it('reads the metric again when its figure is refused, as they may not read its data any more', async () => {
    server['POST /api/metrics/net/query'] = () => refuse(403, 'metrics.no_data');
    await show('/metrics/net', 'Couldn’t work out its figure.');
    server['GET /api/metrics/net'] = () => ({ schema: 1, outline });
    await click('Try again');
    await until(
        () => text().includes('Its data is no longer available, or you don’t have access to it'),
        'what they may still see',
    );
    expect(button('Archive…')).toBeUndefined();
});

/** Net sales, version 3, with a draft of version 4. */
const waiting: MetricSummary = { ...mine, draftVersion: 4 };
const beside = {
    published: { version: 3, unit: mine.unit, figure: { value: 10_000 } },
    changes: [{ what: 'leaves_out', added: ['Test orders'], removed: [], changed: [] }],
};

it('puts a draft beside what is published, and publishes it by what was looked at', async () => {
    server['GET /api/metrics/net'] = () => whole(waiting);
    server['POST /api/metrics/net/draft/compare'] = () => comparing(waiting, 9_000, beside);
    server['POST /api/metrics/net/publish'] = () => whole({ ...mine, version: 4, revision: 6 });
    await show('/metrics/net', 'Version 4 is a draft');
    await until(() => text().includes('Test orders'), 'what it changes');
    const panel = () => host.querySelector('[data-slot="metric-draft"]')!.textContent;
    // What is published stands above, of the same answer, with the dates of both.
    expect(panel()).toContain('Version 4$90Difference−$10');
    expect(panel()).not.toContain('$100');
    expect(panel()).not.toContain('For the last 90 days');
    const above = host.querySelector('[data-slot="metric-figure"]')!.textContent;
    expect(above).toContain('$100');
    // The kind of money stands once, with what the metric means.
    expect(text().split('Collected')).toHaveLength(2);
    expect(text()).toContain('Collected: what was actually paid, not just ordered or invoiced.');
    expect(above).toMatch(/For the last 90 days, Oct 2\s–\sDec 30, 2026/);
    expect(posted('POST /api/metrics/net/query')).toEqual([]);
    const { violations } = await axe.run(host, { rules: { region: { enabled: false } } });
    expect(violations.map(({ id }) => id)).toEqual([]);
    await click('Publish…');
    await until(() => text().includes('Publish version 4 of Net sales?'), 'the question');
    expect(text()).toContain('Dashboards keep the version they use until someone updates them.');
    expect(posted('POST /api/metrics/net/publish')).toEqual([]);
    await click('Publish');
    await until(() => !host.querySelector('[data-slot="metric-draft"]'), 'the page without a draft');
    expect(posted('POST /api/metrics/net/publish')).toEqual([{ version: 4, baseRevision: 5, of: 'mark 5' }]);
});

it('shows what the draft is now when it isn’t what they looked at, and publishes nothing', async () => {
    let now = waiting;
    server['GET /api/metrics/net'] = () => whole(now);
    server['POST /api/metrics/net/draft/compare'] = () => comparing(now, now === waiting ? 9_000 : 8_000, beside);
    server['POST /api/metrics/net/publish'] = () => {
        now = { ...waiting, revision: 6 };
        return refuse(409, 'metrics.conflict');
    };
    await show('/metrics/net', '$90');
    await click('Publish…');
    await click('Publish');
    await until(() => text().includes('$80'), 'the draft now');
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="metric-publish"]')).toBeNull();
    // Refused for what it is, the reasons are said by its name.
    const problems = [{ code: 'same_formula', path: '$', message: 'x', params: { name: 'other' }, metric: 'net' }];
    server['POST /api/metrics/net/publish'] = () => refuse(400, 'metrics.invalid', { problems });
    await click('Publish…');
    await click('Publish');
    await until(() => text().includes('Net sales counts the same as the metric “other”'), 'the reason');
    // Known before, it can't be pressed.
    now = { ...waiting, revision: 7 };
    server['POST /api/metrics/net/draft/compare'] = () => comparing(now, 9_000, { ...beside, problems });
    server['POST /api/metrics/net/archive'] = () => refuse(409, 'metrics.conflict');
    await click('Archive…');
    await click('Archive');
    await until(() => text().includes('It can’t be published:'), 'that it can’t');
    expect(button('Publish…')!.disabled).toBe(true);
    expect(button('Discard…')!.disabled).toBe(false);
});

it('names the dashboards that lose a draft before it is discarded, and the metrics after', async () => {
    const told = vi.spyOn(toast, 'message').mockReturnValue('');
    let now = waiting;
    server['GET /api/metrics/net'] = () => whole(now);
    // One of them over a ratio that divides the draft: the list of those that use it themselves doesn't have it.
    const losesDashboards = [
        { id: 'd1', title: 'Trying things out' },
        { id: 'd3', title: 'Over a ratio' },
    ];
    server['POST /api/metrics/net/draft/compare'] = () => comparing(waiting, 9_000, { ...beside, losesDashboards });
    const use = { status: 'draft', version: 4 };
    server['GET /api/metrics/net/dashboards'] = () => ({
        schema: 1,
        dashboards: [
            { ...use, id: 'd1', title: 'Trying things out' },
            { ...use, id: 'd2', title: 'Month end', version: 3 },
        ],
    });
    server['POST /api/metrics/net/discard'] = () => {
        now = { ...mine, revision: 6 };
        return { schema: 1, freed: false, metric: now, usedBy: ['refund_rate'], dashboards: [], discarded: {} };
    };
    await show('/metrics/net', '$90');
    await until(() => text().includes('Month end'), 'the dashboards');
    await click('Discard…');
    const asked = document.querySelector('[data-slot="metric-discard"]')!;
    await until(() => asked.isConnected && asked.textContent!.includes('Version 3 stays as it is.'), 'the question');
    expect([...asked.querySelectorAll('li')].map((one) => one.textContent)).toEqual([
        'Trying things out',
        'Over a ratio',
    ]);
    await click('Discard draft');
    await until(() => !host.querySelector('[data-slot="metric-draft"]'), 'the page without a draft');
    expect(posted('POST /api/metrics/net/discard')).toEqual([{ version: 4, baseRevision: 5 }]);
    expect(told.mock.calls).toEqual([['These drafts of yours used it and need another one now: refund_rate.']]);
    told.mockRestore();
});

it('asks for the published figure by itself when the draft couldn’t be compared', async () => {
    server['GET /api/metrics/net'] = () => whole(waiting);
    server['POST /api/metrics/net/query'] = () => ({ metric: waiting, value: 10_000, range: null, at: 77 });
    server['POST /api/metrics/net/draft/compare'] = () => refuse(500, 'x');
    await show('/metrics/net', '$100');
    expect(host.querySelector('[data-slot="metric-draft"] [role="alert"]')).not.toBeNull();
    expect(posted('POST /api/metrics/net/query')).toHaveLength(1);
});

it('says what stays of one whose published version its owner can’t read', async () => {
    const hidden: MetricSummary = { ...mine, status: 'draft', version: 4, draftVersion: 4, unseenVersion: 3 };
    server['GET /api/metrics/net'] = () => whole(hidden);
    server['POST /api/metrics/net/draft/compare'] = () => comparing(hidden, 9_000);
    await show('/metrics/net', 'Version 4 is a draft');
    await until(
        () => text().includes('The data behind version 3 is no longer available'),
        'why it doesn’t say what changed',
    );
    // They haven't seen what publishing it would change.
    expect(button('Publish…')).toBeUndefined();
    expect(text()).toContain('It’s published together with a dashboard that uses it.');
    // Others may use what is published, which is said before it is archived.
    await click('Archive…');
    expect(document.querySelector('[data-slot="metric-archive"]')!.textContent).toContain('Dashboards you can’t see');
    await click('Cancel');
    await click('Discard…');
    await until(() => text().includes('Version 3 stays as it is.'), 'the question');
    expect(text()).not.toContain('all of it goes');
});

it('leaves the page of one never published once it is discarded', async () => {
    const draft: MetricSummary = { ...mine, status: 'draft', version: 1, draftVersion: 1 };
    server['GET /api/metrics/net'] = () => whole(draft);
    server['POST /api/metrics/net/draft/compare'] = () => comparing(draft, 9_000);
    server['POST /api/metrics/net/discard'] = () => ({
        ...{ schema: 1, freed: true, metric: null, usedBy: [], dashboards: [], discarded: {} },
    });
    const router = await show('/metrics/net', 'This metric is a draft');
    await until(() => text().includes('$90'), 'its figure');
    // One figure, the one they decide by.
    expect(posted('POST /api/metrics/net/query')).toEqual([]);
    // Its kind of money stands with what it means, and not beside the figure too.
    expect(text().split('Collected')).toHaveLength(2);
    expect(text()).not.toContain('What changed');
    // Nobody else can use it, and it is thrown away rather than archived.
    expect(text()).not.toContain('Dashboards you can’t see');
    expect([...host.querySelectorAll('button')].map((one) => one.textContent)).toEqual([
        'How it’s worked out',
        'Publish…',
        'Discard…',
    ]);
    await click('Discard…');
    await until(() => text().includes('all of it goes'), 'the question');
    await click('Discard draft');
    await until(() => router.state.location.pathname === '/dashboards/metrics', 'the list');
});

it('reads the metric again once when there is no draft any more, and not for ever', async () => {
    const reads = () => sent.filter((one) => one.at === 'GET /api/metrics/net').length;
    server['GET /api/metrics/net'] = () => whole(waiting);
    server['POST /api/metrics/net/draft/compare'] = () => ({ schema: 1, comparison: null });
    await show('/metrics/net', 'Couldn’t load the draft.');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(reads()).toBe(2);
    // Discarded elsewhere, it is gone from the page.
    server['GET /api/metrics/net'] = () => whole({ ...mine, revision: 6 });
    await click('Try again');
    await until(() => !host.querySelector('[data-slot="metric-draft"]'), 'the page without a draft');
});

it('restores one that was archived before it was ever published', async () => {
    const first = { status: 'draft', version: 1, draftVersion: 1 } as const;
    let now: MetricSummary = { ...archived, ...first };
    server['GET /api/metrics/net'] = () => whole(now);
    server['POST /api/metrics/net/draft/compare'] = () => comparing(now, 9_000);
    server['POST /api/metrics/net/restore'] = () => whole((now = { ...mine, ...first, revision: 7 }));
    await show('/metrics/net', 'Restore the metric to publish this draft.');
    await click('Restore');
    await until(() => !!button('Publish…'), 'how it goes on');
    expect(button('Archive…')).toBeUndefined();
});

it('publishes a metric for the first time', async () => {
    const draft: MetricSummary = { ...mine, status: 'draft', version: 1, draftVersion: 1 };
    server['GET /api/metrics/net'] = () => whole(draft);
    server['POST /api/metrics/net/draft/compare'] = () => comparing(draft, 9_000);
    server['POST /api/metrics/net/publish'] = () => whole({ ...mine, version: 1, revision: 6 });
    await show('/metrics/net', '$90');
    await click('Publish…');
    await until(() => text().includes('Publish Net sales?'), 'the question');
    expect(text()).toContain('Everyone who can read its data can see it');
    // No dashboard has a version of it to stay on.
    expect(text()).not.toContain('Dashboards keep the version');
    await click('Publish');
    await until(() => !host.querySelector('[data-slot="metric-draft"]'), 'the published metric');
    expect(posted('POST /api/metrics/net/publish')).toEqual([{ version: 1, baseRevision: 5, of: 'mark 5' }]);
});

/** How a version's figure is worked out, of the metric's save `version`. */
const explaining = (version: number, value: number, more: object = {}) => ({
    ...{ schema: 1, version, metric: { ...mine, version: 3 } },
    answer: {
        ...{ status: 'ok', value, timeZone: 'UTC', at: 1, range: { from: '2026-10-02', to: '2026-12-30' } },
        reads: [
            {
                ...{ ...mine, version: 3, value, arithmetic: 'paid' },
                measures: [{ name: 'paid', op: 'sum', value, rows: 4, unit: mine.unit }],
                data: { dataset: 'ds1', name: 'Shop data', table: 'transactions' },
                ...{ datedBy: ['paid_at'], leftOut: [{ label: 'Test orders', rows: 2, value: 5 }], definition: {} },
            },
        ],
        ...more,
    },
});
const noRows = { status: 'ok', key: [], dates: [], rows: [], total: { rows: 0, counted: 0 }, truncated: false };
const panel = () => document.querySelector('[data-slot="explain-panel"]');

it('says how its figure is worked out in the panel dashboards have, and how a draft’s is', async () => {
    const at = 'POST /api/dashboards/metrics/net/explain';
    server['GET /api/metrics/net'] = () => whole(waiting);
    server['POST /api/metrics/net/draft/compare'] = () => comparing(waiting, 9_000, beside);
    server[at] = () => explaining(5, 10_000);
    server[`${at}/rows`] = () => ({ schema: 1, version: 5, answer: { ...noRows, timeZone: 'UTC', at: 1 } });
    await show('/metrics/net', 'Version 4 is a draft');
    await until(() => !!button('How version 4 is worked out'), 'the draft’s');
    // Nothing of it is asked for before someone does.
    expect(posted(at)).toEqual([]);
    await click('How it’s worked out');
    await until(() => !!panel()?.textContent.includes('Shop data, table transactions'), 'where it reads');
    expect(panel()!.textContent).toContain('Test orders');
    expect(panel()!.querySelector('h2')!.textContent).toBe('Net salesVersion 3');
    // The figure on the page, as of when both were read, so nothing says that it changed.
    expect(posted(at)).toEqual([{ version: 3, at: 88 }]);
    expect(panel()!.textContent).not.toContain('This is now');
    await until(() => posted(`${at}/rows`).length === 1, 'its rows');
    expect(posted(`${at}/rows`)).toEqual([{ version: 3, at: 88, read: 0 }]);
    await click('Close');
    await until(() => !panel(), 'it closed');
    server[at] = () => explaining(5, 9_000);
    await click('How version 4 is worked out');
    await until(() => !!panel()?.textContent.includes('$90'), 'the draft’s figure');
    // As of when the comparison was read: at another time the last 90 days are others.
    expect(posted(at).at(-1)).toEqual({ version: 4, at: 88 });
    // Both open from this page: it says which one it is.
    expect(panel()!.querySelector('h2')!.textContent).toBe('Net salesVersion 4, draft');
});

it('reads the page again when a draft is in another unit than the page says', async () => {
    const at = 'POST /api/dashboards/metrics/net/explain';
    const dollars = { ...mine.unit, minorUnits: false } as MetricSummary['unit'];
    let unit = mine.unit;
    server['GET /api/metrics/net'] = () => whole(waiting);
    server['POST /api/metrics/net/draft/compare'] = () => comparing({ ...waiting, unit }, 9_000, beside);
    server[at] = () => {
        const answer = explaining(5, 9_000);
        return { ...answer, metric: { ...answer.metric, unit } };
    };
    server[`${at}/rows`] = () => ({ schema: 1, version: 5, answer: { ...noRows, timeZone: 'UTC', at: 1 } });
    await show('/metrics/net', '$90');
    unit = dollars;
    await click('How version 4 is worked out');
    await until(() => host.querySelector('[data-slot="metric-draft"]')!.textContent.includes('$9,000'), 'the page now');
    await until(() => !!panel()?.textContent.includes('$9,000'), 'the panel now');
    // Read again once: from then on they agree.
    expect(posted(at)).toHaveLength(2);
});

it('reads the page again when the data is lost while a figure is explained', async () => {
    server['GET /api/metrics/net'] = () => whole(net);
    server['POST /api/metrics/net/query'] = () => ({ metric: net, value: 10_000, range: null, at: 77 });
    server['POST /api/dashboards/metrics/net/explain'] = () => {
        server['GET /api/metrics/net'] = () => ({ schema: 1, outline });
        return refuse(404, 'metrics.not_found');
    };
    await show('/metrics/net', '$100');
    await click('How it’s worked out');
    await until(() => text().includes('Its data is no longer available'), 'what they may still see');
    expect(text()).not.toContain('$100');
});

it('reads the page again when the draft explained was saved since, and stays open', async () => {
    const at = 'POST /api/dashboards/metrics/net/explain';
    let now = waiting;
    server['GET /api/metrics/net'] = () => whole(now);
    server['POST /api/metrics/net/draft/compare'] = () =>
        comparing(now, now === waiting ? 9_000 : 8_000, { ...beside, at: now === waiting ? 88 : 99 });
    server[at] = () => ({ ...explaining(now.revision!, 8_000), units: 'cents' });
    server[`${at}/rows`] = () => ({ schema: 1, version: now.revision, answer: { ...noRows, timeZone: 'UTC', at: 1 } });
    await show('/metrics/net', '$90');
    now = { ...waiting, revision: 6 };
    await click('How version 4 is worked out');
    await until(() => host.querySelector('[data-slot="metric-draft"]')!.textContent.includes('$80'), 'the page now');
    await until(() => !!panel()?.textContent.includes('$80.00'), 'the figure in the panel');
    expect(panel()!.textContent).not.toContain('This is now');
    // Asked about once the page has the draft now, and as of when that was read; so are its rows, in its units.
    expect(posted(at)).toEqual([
        { version: 4, at: 88 },
        { version: 4, at: 99 },
    ]);
    await until(() => posted(`${at}/rows`).length > 0, 'its rows');
    expect(posted(`${at}/rows`).at(-1)).toEqual({ version: 4, at: 99, units: 'cents', read: 0 });
    // What is published by is what the page has now.
    server['POST /api/metrics/net/publish'] = () => refuse(409, 'metrics.conflict');
    await click('Close');
    await click('Publish…');
    await click('Publish');
    expect(posted('POST /api/metrics/net/publish')).toEqual([{ version: 4, baseRevision: 6, of: 'mark 6' }]);
});

it('says when the draft couldn’t be read, and that an archived one waits for its metric', async () => {
    server['GET /api/metrics/net'] = () => whole({ ...archived, draftVersion: 4 });
    server['POST /api/metrics/net/draft/compare'] = () => refuse(500, 'x');
    await show('/metrics/net', 'Couldn’t load the draft.');
    server['POST /api/metrics/net/draft/compare'] = () => comparing({ ...archived, draftVersion: 4 }, 9_000, beside);
    await click('Try again');
    await until(() => text().includes('Restore the metric to publish this draft.'), 'what it waits for');
    expect(button('Publish…')).toBeUndefined();
    expect(button('Discard…')).toBeDefined();
});

it('tells who left the page meanwhile how it went, by the metric’s name', async () => {
    const told = vi.spyOn(toast, 'error').mockReturnValue('');
    let answer!: (response: Response) => void;
    server['POST /api/metrics/net/archive'] = () => new Promise((resolve) => (answer = resolve));
    const router = await show('/metrics/net', '$105,829');
    await click('Archive…');
    await click('Archive');
    await act(() => router.navigate('/dashboards'));
    sent = [];
    await act(async () => answer(refuse(409, 'metrics.conflict')));
    await until(() => told.mock.calls.length, 'the message');
    expect(told.mock.calls).toEqual([['Couldn’t archive Net sales.']]);
    // Nothing is read again for a page that is gone.
    expect(sent).toEqual([]);
    told.mockRestore();
});

it('lets an admin take over one nobody can change', async () => {
    server['GET /api/metrics/net'] = () => whole({ ...net, canTakeOver: true });
    server['POST /api/metrics/net/take-over'] = () => whole(mine);
    await show('/metrics/net', 'Nobody can change this metric');
    await until(() => text().includes('Owned by Bob'), 'its owner');
    expect(text()).toContain('Bob has left or can’t read its data any more.');
    expect(text()).not.toContain('Ask Bob');
    expect(button('Archive…')).toBeUndefined();
    await click('Take over');
    await until(() => text().includes('Owned by you'), 'the new owner');
    expect(posted('POST /api/metrics/net/take-over')).toEqual([undefined]);
    expect(button('Take over')).toBeUndefined();
});

it('leads a ratio’s owner to its figures over newer parts, unless they keep the ones it has', async () => {
    const part = { metric: 'refunds', version: 1, label: 'Refunds', newer: 2 };
    server['GET /api/metrics/net'] = () => whole({ ...mine, newerParts: [part] });
    await show('/metrics/net', 'Net sales uses Refunds, which has a newer definition.');
    expect(host.querySelector('a[href="/metrics/net/newer-parts"]')).not.toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);
    server['GET /api/metrics/net'] = () => whole({ ...mine, newerParts: [{ ...part, kept: true }] });
    await show('/metrics/net', 'Version 3, published');
    expect(text()).not.toContain('newer definition');
    await act(async () => root.unmount());
    // The draft right below moves to one of them already: only the other is named.
    root = createRoot(host);
    const sales = { metric: 'gross_sales', version: 1, label: 'Sales', newer: 3 };
    server['GET /api/metrics/net'] = () => whole({ ...waiting, newerParts: [{ ...part, drafted: true }, sales] });
    server['POST /api/metrics/net/draft/compare'] = () => comparing(waiting, 9_000, beside);
    await show('/metrics/net', 'Net sales uses Sales, which has a newer definition.');
});

it('says whom to ask about someone else’s, with nothing to press', async () => {
    server['GET /api/metrics/net'] = () => whole(net);
    // Its revision is its owner's alone.
    server['POST /api/metrics/net/query'] = () => ({ metric: net, value: 10_582_900, range: null, at: 1 });
    await show('/metrics/net', 'Ask Bob if something should change.');
    await until(() => text().includes('$105,829'), 'its figure');
    expect([...host.querySelectorAll('button')].map((one) => one.textContent)).toEqual(['How it’s worked out']);
});

it('tells who can’t read its data only what it means and whose it is', async () => {
    server['GET /api/metrics/net'] = () => ({ schema: 1, outline });
    await show('/metrics/net', 'Its data is no longer available, or you don’t have access to it');
    await until(() => text().includes('Owned by Bob'), 'its owner');
    expect(text()).toContain('Payments minus refunds.');
    expect(posted('POST /api/metrics/net/query')).toEqual([]);
});

it('says why there is no figure, and asks again when it failed', async () => {
    server['POST /api/metrics/net/query'] = () => refuse(500, 'x');
    await show('/metrics/net', 'Couldn’t work out its figure.');
    server['POST /api/metrics/net/query'] = () => refuse(409, 'metrics.unit_changed');
    await click('Try again');
    await until(() => text().includes('Its unit changed.'), 'the reason');
    act(() => root.unmount());
    root = createRoot(host);
    server['GET /api/metrics/none'] = () => refuse(500, 'x');
    await show('/metrics/none', 'No.');
    expect(button('Try again')).toBeDefined();
});

it('has its words with it when it is opened by its address, whatever becomes of other dictionaries', async () => {
    const routes = ROUTES as unknown as Record<string, string[]>;
    const brought = [...routes.root!, ...routes['dashboards:metric']!];
    // A page's own instance takes the place of the one the other tests have.
    const shared = getI18n();
    onTestFinished(() => setI18n(shared));
    const read = (ns: string) => shared.getResourceBundle('en-US', ns) as object;
    const page = pageInstance({
        locale: 'en-US',
        dir: 'ltr',
        manifest: { release: '', locales: {} },
        resources: { 'en-US': structuredClone(Object.fromEntries(brought.map((ns) => [ns, read(ns)]))) },
        offered: ['en-US'],
    });
    await show('/metrics/net', '$105,829', page);
    expect(text()).toContain('Collected: what was actually paid, not just ordered or invoiced.');
    expect(rawKeysIn(host)).toEqual([]);
});

it('says the same of an address that leads nowhere as without metrics, and the way to the dashboards', async () => {
    server['GET /api/metrics/none'] = () => refuse(404, 'metrics.not_found');
    await show('/metrics/none', 'This page isn’t available. The address may be wrong, or it isn’t open to you.');
    const page = host.innerHTML;
    expect(host.querySelector('h1')!.textContent).toBe('Dashboards');
    expect(host.querySelector('a[href="/dashboards"]')!.textContent).toBe('Back to Dashboards');
    expect(button('Try again')).toBeUndefined();
    const { violations } = await axe.run(host, { rules: { region: { enabled: false } } });
    expect(violations.map(({ id }) => id)).toEqual([]);
    act(() => root.unmount());
    root = createRoot(host);
    [flags, sent] = [['dashboards'], []];
    // One that is there: nothing is asked, so nothing can tell.
    await show('/metrics/net', 'This page isn’t available. The address may be wrong, or it isn’t open to you.');
    expect(host.innerHTML).toBe(page);
    expect(sent).toEqual([]);
    const context = { params: { id: 'net' }, t: getI18n().t, title: { key: 'net', title: 'Net sales' } };
    expect(metricHandle.crumb!(context as unknown as CrumbContext)).toEqual([
        { label: 'Dashboards', to: '/dashboards' },
        { label: 'Metrics', to: '/dashboards/metrics' },
        { label: 'Net sales' },
    ]);
});

describe('its versions', () => {
    const at = 'POST /api/metrics/net/versions/compare';
    const out = (version: number, publishedBy = 'u-ada') => ({
        ...{ version, status: 'published', savedAt: 1, savedBy: publishedBy, publishedBy },
        publishedAt: Date.UTC(2026, 9, version, 12),
    });
    const left = (name: string) => [{ what: 'leaves_out', added: [name], removed: [], changed: [] }];
    const list = () => host.querySelector('[data-slot="metric-versions"]');

    it('says when each came out, by whom, and what changed since the one before', async () => {
        const draft = { version: 4, status: 'draft', savedAt: 9, savedBy: 'u-ada' };
        server['GET /api/metrics/net'] = () => ({ ...whole(mine), versions: [draft, out(3), out(2, 'u-bob'), out(1)] });
        let asked: unknown[] = [];
        server[at] = () => {
            asked = posted(at);
            const { from, to } = asked.at(-1) as { from: number; to: number };
            return { schema: 1, from, to, changes: left(`${from} to ${to}`) };
        };
        await show('/metrics/net', 'Versions');
        // The newest says it at once, and the draft has its own place.
        await until(() => text().includes('2 to 3'), 'what changed last');
        await until(() => !!list()?.textContent.includes('Version 2published Oct 2, 2026 by Bob'), 'who');
        expect(list()!.textContent).toContain('Version 3published Oct 3, 2026 by you');
        expect(list()!.textContent).not.toContain('Version 4');
        const { violations } = await axe.run(list()!, { rules: { region: { enabled: false } } });
        expect(violations.map(({ id }) => id)).toEqual([]);
        const toggles = () => [...list()!.querySelectorAll<HTMLElement>('button[aria-expanded][aria-controls]')];
        const what = toggles().filter((one) => one.textContent === 'What changed');
        // Nothing is older than the first.
        expect(what.map((one) => one.getAttribute('aria-expanded'))).toEqual(['true', 'false']);
        await act(async () => what[1]!.click());
        await until(() => text().includes('1 to 2'), 'what changed before');
        expect(list()!.querySelector('[role="combobox"]')).toBeNull();
        expect(asked).toEqual([
            { from: 2, to: 3 },
            { from: 1, to: 2 },
        ]);
        await act(async () => what[0]!.click());
        expect(text()).not.toContain('2 to 3');
    });

    it('isn’t there with one published version', async () => {
        server['GET /api/metrics/net'] = () => ({ ...whole(mine), versions: [out(3)] });
        await show('/metrics/net', 'Dashboards that use it');
        expect(list()).toBeNull();
        expect(posted(at)).toEqual([]);
    });

    it('reads the page again when a version can’t be read any more, and compares what is left', async () => {
        let versions = [out(3), out(2), out(1)];
        server['GET /api/metrics/net'] = () => ({ ...whole(mine), versions });
        server[at] = () => {
            const { from, to } = posted(at).at(-1) as { from: number; to: number };
            return versions.some(({ version }) => version === from)
                ? { schema: 1, from, to, changes: left(`${from} to ${to}`) }
                : refuse(404, 'metrics.not_found');
        };
        await show('/metrics/net', '2 to 3');
        const toggle = () => host.querySelector<HTMLElement>('[aria-label="What changed in version 3"]')!;
        await act(async () => toggle().click());
        // Version 2 is lost while the list is open.
        versions = [out(3), out(1)];
        await act(async () => toggle().click());
        await until(() => text().includes('1 to 3'), 'what is left');
        expect(list()!.textContent).not.toContain('Version 2');
        expect(list()!.textContent).toContain('Since version 1');
        expect(text()).not.toContain('Couldn’t compare');
    });

    it('shows five versions until someone asks for all', async () => {
        const versions = [7, 6, 5, 4, 3, 2, 1].map((version) => out(version));
        server['GET /api/metrics/net'] = () => ({ ...whole(mine), versions });
        server[at] = () => ({ schema: 1, from: 6, to: 7, changes: left('Test orders') });
        await show('/metrics/net', 'Versions');
        const rows = () => list()!.querySelectorAll(':scope > ul > li').length;
        expect(rows()).toBe(5);
        await click('Show all 7');
        expect(rows()).toBe(7);
    });

    it('says when what changed can’t be told, or couldn’t be read', async () => {
        server['GET /api/metrics/net'] = () => ({ ...whole(mine), versions: [out(3), out(1)] });
        server[at] = () => refuse(500, 'x');
        await show('/metrics/net', 'Couldn’t compare these versions.');
        // The version between them isn't theirs to read, so which one it is compared with is said.
        expect(list()!.textContent).toContain('Since version 1');
        server[at] = () => ({ schema: 1, from: 1, to: 3, hidden: 1 });
        await click('Try again');
        await until(() => text().includes('The data behind version 1'), 'why not');
    });
});

describe('once its data was deleted', () => {
    const gone = { metric: 'net', ownerUserId: 'u-ada', revision: 6, id: 'm-1', version: 3, status: 'published' };
    const answers = (more: object) => ({ schema: 1, dataGone: { ...gone, ...more } });
    const inUse = { canArchive: true, onDashboards: true };
    const old = { archivedAt: 1, revision: 7, canRemove: true, onDashboards: true };

    it('can be archived and then removed for good, each by what is shown', async () => {
        server['GET /api/metrics/net'] = () => answers({ ...inUse, definition: { label: 'Net sales' } });
        server['POST /api/metrics/net/archive'] = () => answers({ ...old, definition: { label: 'Net sales' } });
        server['POST /api/metrics/net/remove'] = () => ({ schema: 1, removed: 'net' });
        const router = await show('/metrics/net', 'This metric has no data any more');
        expect(text()).toContain('Net sales');
        expect(text()).toContain('Published dashboards use this metric.');
        // What is known for sure isn't said again as a guess.
        expect(text()).not.toContain('Dashboards you can’t see');
        // Nobody asks for a figure there can't be.
        expect(posted('POST /api/metrics/net/query')).toEqual([]);
        const { violations } = await axe.run(host, { rules: { region: { enabled: false } } });
        expect(violations.map(({ id }) => id)).toEqual([]);
        await click('Archive…');
        await until(() => text().includes('You can’t restore it later'), 'the question');
        await click('Archive');
        await until(() => !!button('Remove…'), 'what is left to do');
        expect(posted('POST /api/metrics/net/archive')).toEqual([{ baseRevision: 6, id: 'm-1' }]);
        await click('Remove…');
        await until(() => text().includes('They’ll say that the metric is gone.'), 'what it does to dashboards');
        expect(posted('POST /api/metrics/net/remove')).toEqual([]);
        await click('Remove for good');
        await until(() => router.state.location.pathname === '/dashboards/metrics', 'the list');
        expect(posted('POST /api/metrics/net/remove')).toEqual([{ baseRevision: 7, id: 'm-1' }]);
    });

    it('is removed only as the metric that is shown', async () => {
        server['GET /api/metrics/net'] = () => answers({ ...old, ownerUserId: 'u-bob', canTakeOver: true });
        server['POST /api/metrics/net/remove'] = () => {
            // Removed by someone else meanwhile, and the name is another metric's.
            server['GET /api/metrics/net'] = () => answers({ ...old, id: 'm-2', revision: 9, onDashboards: undefined });
            return refuse(409, 'metrics.conflict');
        };
        await show('/metrics/net', 'This metric has no data any more');
        // An admin isn't told what it was called. Taking it over would lead nowhere yet.
        expect(host.querySelector('h1')!.textContent).toBe('net');
        expect(button('Take over')).toBeUndefined();
        await click('Remove…');
        await click('Remove for good');
        await until(() => !!host.querySelector('[role="alert"]'), 'that it wasn’t');
        expect(document.querySelector('[data-slot="metric-remove"]')).toBeNull();
        expect(text()).toContain('No published dashboard uses it.');
        await click('Remove…');
        expect(text()).not.toContain('They’ll say that the metric is gone.');
        await click('Remove for good');
        expect(posted('POST /api/metrics/net/remove')).toEqual([
            { baseRevision: 7, id: 'm-1' },
            { baseRevision: 9, id: 'm-2' },
        ]);
    });

    it('shows that by itself when a figure or a draft’s comparison finds it, and doesn’t ask for ever', async () => {
        const reads = () => sent.filter((one) => one.at === 'GET /api/metrics/net').length;
        const notFound = () => refuse(404, 'metrics.not_found');
        const deleted = (metric: MetricSummary) => () => {
            server['GET /api/metrics/net'] = () => answers(metric.archivedAt ? old : inUse);
            return notFound();
        };
        // Archived, the usual page would promise that it can be restored.
        server['GET /api/metrics/net'] = () => whole(archived);
        server['POST /api/metrics/net/query'] = deleted(archived);
        await show('/metrics/net', 'This metric has no data any more');
        expect(button('Restore')).toBeUndefined();
        expect(reads()).toBe(2);
        await act(async () => root.unmount());
        // A metric never published has no other figure than its draft's.
        const draft: MetricSummary = { ...mine, status: 'draft', version: 1, draftVersion: 1 };
        root = createRoot(host);
        server['GET /api/metrics/net'] = () => whole(draft);
        server['POST /api/metrics/net/draft/compare'] = deleted(draft);
        await show('/metrics/net', 'This metric has no data any more');
        expect(reads()).toBe(4);
        await act(async () => root.unmount());
        // Refused each time while the metric itself is answered: said, with a way to try again.
        root = createRoot(host);
        server['GET /api/metrics/net'] = () => whole(waiting);
        server['POST /api/metrics/net/query'] = notFound;
        server['POST /api/metrics/net/draft/compare'] = notFound;
        await show('/metrics/net', 'Couldn’t load the draft.');
        await until(() => text().includes('Couldn’t work out its figure.'), 'that there is no figure');
        await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
        expect(reads()).toBe(6);
    });

    it('is removed at once when it was never published', async () => {
        server['GET /api/metrics/net'] = () =>
            answers({ status: 'draft', id: undefined, version: 1, canArchive: true, canRemove: true });
        await show('/metrics/net', 'It was never published.');
        expect(text()).not.toContain('No published dashboard');
        expect(button('Archive…')).toBeUndefined();
        expect(button('Remove…')).toBeDefined();
        expect(text()).not.toContain('Dashboards you can’t see');
    });
});
