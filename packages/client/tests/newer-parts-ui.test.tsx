// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { toast } from 'sonner';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { NewerPart } from '@socio/shared/metrics/api';
import type { PartsComparison, PartsWay } from '@socio/shared/metrics/compare-parts';
import type { WorkspaceState } from '@socio/shared/types';

import NewerPartsRoute from '../src/modules/dashboards/NewerParts.route';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// A ratio beside itself over the newer versions of its parts, for its owner.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const shellWith = (on: string[], me = 'u-ada') =>
    ({
        workspace: {
            user: { id: me, name: 'Ada', role: 'member' },
            ...{ flags: { on }, spaces: [], dots: [] },
        } as unknown as WorkspaceState,
    }) as unknown as Shell;
const way = (take: string[], values: Array<number | null>, more: Partial<PartsWay> = {}): PartsWay => ({
    ...{ take, unit: { unit: 'percent' }, problems: [] },
    figures: values.map((value) => (value === null ? { value, empty: 'not_sampled' } : { value })),
    ...more,
});
const refunds: NewerPart = { metric: 'refunds', version: 1, newer: 2, label: 'Refunds' };
const orders: NewerPart = { metric: 'orders', version: 3, newer: 4, label: 'Orders' };
const comparisonOf = (more: Partial<PartsComparison> = {}): PartsComparison => ({
    ...{ of: 'first', metric: 'refund_rate', label: 'Refund rate', version: 2, at: 1 },
    parts: [{ ...orders, changes: [{ what: 'leaves_out', added: ['Test orders'], removed: [], changed: [] }] }],
    periods: [
        { period: 'this_month', from: '2025-12-01', to: '2025-12-15' },
        { period: 'previous_month', from: '2025-11-01', to: '2025-11-30' },
        { period: 'trailing_12_months', from: '2025-01-01', to: '2025-12-15' },
    ],
    ways: [way([], [0.1, 0.1, 0.1]), way(['orders'], [0.1, 0.15, 0.08])],
    ...more,
});

let host: HTMLDivElement;
let root: Root;
let sent: Array<{ at: string; body: unknown }>;
/** What each request is answered, by its method; one that isn't there fails. */
let answers: Record<string, () => object | Promise<object>>;
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    sent = [];
    vi.stubGlobal('fetch', async (at: string, init: RequestInit = {}) => {
        const method = init.method ?? 'GET';
        sent.push({ at: `${method} ${at}`, body: init.body ? JSON.parse(String(init.body)) : undefined });
        const answer = await answers[method]?.();
        if (answer instanceof Response) {
            return answer;
        }
        return answer
            ? Response.json(answer)
            : Response.json(
                  { error: 'Only its owner can change this metric.', code: 'metrics.forbidden' },
                  { status: 403 },
              );
    });
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});

let router: ReturnType<typeof createMemoryRouter>;
const open = async (on = ['dashboards', 'metrics'], me?: string) => {
    // The same page, where only who looks at it is another.
    router = me
        ? router
        : createMemoryRouter(
              [
                  { path: '/metrics/:id/newer-parts', element: <NewerPartsRoute /> },
                  { path: '/dashboards', element: <p>Dashboards</p> },
              ],
              { initialEntries: ['/metrics/refund_rate/newer-parts'] },
          );
    await act(async () =>
        root.render(
            <ShellContext value={shellWith(on, me)}>
                <RouterProvider router={router} />
            </ShellContext>,
        ),
    );
};
const button = (name: string) =>
    [...host.querySelectorAll('button')].find((one) => (one.getAttribute('aria-label') ?? one.textContent) === name)!;
const press = (name: string) => act(async () => button(name).click());
const rows = (table = 0) =>
    [...host.querySelectorAll('table')[table]!.querySelectorAll('tbody tr')].map((row) =>
        [...row.querySelectorAll('td')].map((cell) => cell.textContent),
    );
/** An answer that comes when it is told to. */
const held = () => {
    let give!: (answer: object) => void;
    const answer = new Promise<object>((resolve) => (give = resolve));
    return { answer: () => answer, give: (what: object) => act(async () => give(what)) };
};

it('shows the ratio as it is beside itself with the newer part, and what changed in that', async () => {
    answers = { POST: () => ({ comparison: comparisonOf() }) };
    await open();
    expect(sent).toEqual([{ at: 'POST /api/metrics/refund_rate/newer-parts/compare', body: undefined }]);
    expect(host.querySelector('h2')!.textContent).toBe('Orders');
    expect(host.textContent).toContain('Refund rate uses a metric that has a newer definition.');
    expect(host.textContent).toContain('Refund rate uses version 3. The newest is version 4.');
    expect(rows()).toEqual([
        ['10%', '10%', 'The same'],
        ['10%', '15%', '+5 pts'],
        ['10%', '8%', '−2 pts'],
    ]);
    expect(host.textContent).toContain('It now also leaves out “Test orders”.');
    // One newer part has no "both".
    expect(host.querySelectorAll('table')).toHaveLength(1);
});

it('has a card for each of two parts and one for both, with why one can’t be published or has no figure', async () => {
    const problem = { path: '$', message: '', code: 'ratio_currencies' };
    const euros: PartsWay = { take: ['refunds'], problems: [problem] };
    const ways = [
        way([], [0.1, null, 0.1]),
        euros,
        way(['orders'], [0.2, null, 0.2]),
        way(['refunds', 'orders'], [1, 1, 1]),
    ];
    ways[2]!.figures![2] = { failed: true };
    answers = { POST: () => ({ comparison: comparisonOf({ parts: [refunds, orders], ways }) }) };
    await open();
    expect([...host.querySelectorAll('h2')].map((one) => one.textContent)).toEqual([
        'Refunds',
        'Orders',
        'Both together',
    ]);
    expect(rows(0)[0]).toEqual(['10%', '–', '–']);
    expect(host.querySelector('section')!.textContent).toContain('It can’t be published this way:');
    expect(host.querySelector('section')!.textContent).toContain(
        'The two amounts Refund rate compares are in different currencies',
    );
    expect(rows(1)).toEqual([
        ['10%', '20%', '+10 pts'],
        ['–', '–', '–'],
        ['10%', 'Couldn’t work it out', '–'],
    ]);
    // The same of both columns is said once; of one of them, with which.
    const table = host.querySelectorAll('table')[1]!.textContent!;
    expect(table.match(/No figure: how much there was then/g)).toHaveLength(1);
    expect(table).not.toContain('As it is: No figure');
    expect(host.querySelectorAll('table')[2]!.textContent).toContain('As it is: No figure: how much there was then');
    expect(
        [...host.querySelectorAll('table')[1]!.querySelectorAll('th span:first-child')].map((one) => one.textContent),
    ).toEqual(['Dates', 'This month', 'Last month', 'Last 12 months']);
    // Of the older version of Refunds or Orders, the owner can't read the data.
    expect(host.textContent).toContain('You don’t have access to the data behind version 3');
});

it('says why the ratio as it is has no figures', async () => {
    const problems = [{ path: '$.numerator', message: '', code: 'part_unfit', params: { name: 'refunds' } }];
    answers = {
        POST: () => ({ comparison: comparisonOf({ ways: [{ take: [], problems }, way(['orders'], [1, 1, 1])] }) }),
    };
    await open();
    expect(host.textContent).toContain('As it is, there are no figures:Refund rate divides the metric “refunds”');
    expect(rows()[0]).toEqual(['–', '100%', '–']);
    // Out of use only: the figures are there, and what is wrong is told of the way to publish.
    const out = [{ ...problems[0]!, code: 'part_archived' }];
    act(() => root.unmount());
    root = createRoot(host);
    const ways = [way([], [1, 1, 1], { problems: out }), way(['orders'], [1, 1, 1], { problems: out })];
    answers = { POST: () => ({ comparison: comparisonOf({ ways }) }) };
    await open();
    expect(host.textContent!.match(/which is archived/g)).toHaveLength(1);
});

it('keeps each part’s answer apart, whichever comes first, and one press of a part at a time', async () => {
    const ways = [[], ['refunds'], ['orders'], ['refunds', 'orders']].map((take) => way(take, [1, 1, 1]));
    answers = { POST: () => ({ comparison: comparisonOf({ parts: [refunds, orders], ways }) }) };
    await open();
    const [first, second] = [held(), held()];
    answers.PUT = first.answer;
    await press('Keep version 1 of Refunds');
    answers.PUT = second.answer;
    await press('Keep version 3 of Orders');
    expect(sent.slice(1).map(({ body }) => body)).toEqual([
        { keep: { refunds: 2 }, of: 'first' },
        { keep: { orders: 4 }, of: 'first' },
    ]);
    // Until each is answered it can't be pressed again, so an Undo never overtakes a Keep.
    const [mine, other] = [button('Keep version 1 of Refunds'), button('Keep version 3 of Orders')];
    expect([mine.disabled, other.disabled]).toEqual([true, true]);
    const kept = (part: NewerPart) => ({ ...part, kept: true });
    await second.give({ newerParts: [kept(refunds), kept(orders)] });
    expect([mine.disabled, other.disabled]).toEqual([true, false]);
    expect(button('Keep version 1 of Refunds')).toBeTruthy();
    answers.PUT = () => ({ newerParts: [kept(refunds), orders] });
    await press('Tell me about Orders again');
    expect(button('Keep version 3 of Orders')).toBeTruthy();
    expect(sent.at(-1)!.body).toEqual({ keep: { orders: null }, of: 'first' });
    // It says of Orders what was when it was asked: only what it says of Refunds counts.
    await first.give({ newerParts: [kept(refunds), kept(orders)] });
    expect(button('Tell me about Refunds again').disabled).toBe(false);
    expect(button('Keep version 3 of Orders')).toBeTruthy();
});

it('says that it couldn’t keep a version only while the page is there', async () => {
    const error = vi.spyOn(toast, 'error').mockReturnValue(1);
    const down = () => Response.json({ error: 'No.' }, { status: 500 });
    answers = { POST: () => ({ comparison: comparisonOf() }), PUT: down };
    await open();
    await press('Keep version 3 of Orders');
    expect(error).toHaveBeenCalledOnce();
    expect(button('Keep version 3 of Orders').disabled).toBe(false);
    const late = held();
    answers.PUT = late.answer;
    await press('Keep version 3 of Orders');
    act(() => root.unmount());
    root = createRoot(host);
    await late.give(down());
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
});

const refusal = (code: string, status: number) => () => Response.json({ error: `Refused: ${code}.`, code }, { status });
const NOW = 'Something changed since you opened this page. This is how it is now.';

it('saves nothing by a comparison that isn’t so any more, and shows what is', async () => {
    answers = { POST: () => ({ comparison: comparisonOf({ unsteady: true }) }), PUT: refusal('metrics.conflict', 409) };
    await open();
    expect(rows()[1]).toEqual(['10%', '15%', '–']);
    const orders5 = { ...orders, newer: 5 };
    answers.POST = () => ({ comparison: comparisonOf({ of: 'second', parts: [orders5] }) });
    await press('Keep version 3 of Orders');
    expect(host.querySelector('[role=alert]')!.textContent).toBe(`Nothing was saved. ${NOW}`);
    expect(host.textContent).toContain('The newest is version 5.');
    // It is said until they press again, which goes with what they see by then.
    answers.PUT = () => ({ newerParts: [{ ...orders5, kept: true }] });
    await press('Keep version 3 of Orders');
    expect(host.querySelector('[role=alert]')).toBeNull();
    expect(sent.at(-1)!.body).toEqual({ keep: { orders: 5 }, of: 'second' });
    // Nothing left to compare.
    answers = { POST: () => ({ comparison: null }), PUT: refusal('metrics.conflict', 409) };
    await press('Tell me about Orders again');
    expect(host.textContent).toContain(
        `Nothing was saved. ${NOW}None of this ratio’s parts has a newer version to compare now.`,
    );
});

it.each([
    ['somebody else’s by now', refusal('metrics.forbidden', 403)],
    ['out of their sight by now', refusal('metrics.not_found', 404)],
])('takes away the figures of a ratio that is %s', async (_what, refused) => {
    answers = { POST: () => ({ comparison: comparisonOf() }) };
    await open();
    answers = { POST: refused, PUT: refused };
    await press('Keep version 3 of Orders');
    expect(host.querySelector('table')).toBeNull();
    expect(host.textContent).toContain(`Nothing was saved. ${NOW}Refused: metrics.`);
});

it('looks again when they come back to the tab, and says so only when more than the figures changed', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const comeBack = async () => {
        window.dispatchEvent(new Event('blur'));
        now.mockReturnValue(Date.now() + 60_000);
        await act(async () => window.dispatchEvent(new Event('focus')));
    };
    answers = { POST: () => ({ comparison: comparisonOf() }) };
    await open();
    answers.POST = () => ({
        comparison: comparisonOf({ ways: [way([], [0.1, 0.1, 0.1]), way(['orders'], [0.1, 0.2, 0.08])] }),
    });
    await comeBack();
    expect([rows()[1], host.querySelector('[role=alert]')]).toEqual([['10%', '20%', '+10 pts'], null]);
    // A line that is down for a moment takes nothing away.
    answers.POST = refusal('inference.down', 503);
    await comeBack();
    expect(rows()[1]).toEqual(['10%', '20%', '+10 pts']);
    // Pressed while it looks: what it finds is of before.
    const late = held();
    answers.POST = late.answer;
    await comeBack();
    answers.PUT = () => ({ newerParts: [{ ...orders, kept: true }] });
    await press('Keep version 3 of Orders');
    await late.give({ comparison: comparisonOf() });
    expect(button('Tell me about Orders again')).toBeTruthy();
    answers.POST = () => ({ comparison: comparisonOf({ of: 'second', parts: [{ ...orders, newer: 5 }] }) });
    await comeBack();
    expect(host.querySelector('[role=alert]')!.textContent).toBe(NOW);
    expect(host.textContent).toContain('The newest is version 5.');
    answers.POST = refusal('metrics.forbidden', 403);
    await comeBack();
    expect(host.querySelector('table')).toBeNull();
    now.mockRestore();
});

it('is another page for another person, signed in meanwhile', async () => {
    answers = { POST: () => ({ comparison: comparisonOf() }) };
    await open();
    answers.POST = refusal('metrics.forbidden', 403);
    await open(undefined, 'u-bob');
    expect(host.querySelector('table')).toBeNull();
    expect(host.textContent).toContain('Refused: metrics.forbidden.');
});

it('says so to anyone but the owner, and isn’t there without metrics', async () => {
    answers = {};
    await open();
    expect(host.querySelector('[role=alert]')!.textContent).toContain('Only its owner can change this metric.');
    answers.POST = () => ({ comparison: comparisonOf() });
    await press('Try again');
    expect(rows()).toHaveLength(3);
    act(() => root.unmount());
    root = createRoot(host);
    await open(['dashboards']);
    expect(host.textContent).toBe('Dashboards');
});
