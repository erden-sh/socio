// @vitest-environment jsdom
/** What a figure means and who defined it, for people who aren't shown how it is worked out. */
import axe from 'axe-core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DashboardBlocks, type DashboardBlocksProps } from '@socio/plugin-ui/blocks';
import { readDashboardDefinition } from '@socio/shared/dashboards/definition';
import type { CountChanges, NewerFigure } from '@socio/shared/dashboards/recount';
import type { MetricUnit } from '@socio/shared/metrics/units';

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

const def = readDashboardDefinition({
    schema: 1,
    title: 'Acme',
    sources: { pay: { dataset: 'ds', table: 'payments' } },
    layout: { rows: [{ blocks: ['tiles', 'chart'] }, { blocks: ['plain'] }] },
    blocks: {
        tiles: {
            type: 'tiles',
            title: 'Sales',
            query: {
                source: 'pay',
                measures: ['net', 'refunds'].map((name) => ({ name, op: 'sum', field: 'amount' })),
            },
            tiles: [
                { label: 'Net sales', measure: 'net' },
                { label: 'Refunds', measure: 'refunds' },
            ],
        },
        chart: {
            type: 'bar',
            title: 'Sales by region',
            query: {
                source: 'pay',
                measures: ['net', 'refunds'].map((name) => ({ name, op: 'sum', field: 'amount' })),
                groupBy: ['region'],
            },
            xLabel: 'Region',
            series: [
                { column: 'net', label: 'Net' },
                { column: 'refunds', label: 'Back' },
            ],
        },
        plain: {
            type: 'tiles',
            title: 'Rows',
            query: { source: 'pay', measures: [{ name: 'net', op: 'count' }] },
            tiles: [{ label: 'Rows', measure: 'net' }],
        },
    },
})!;
const NET = { meaning: 'Payments received minus refunds.', owner: 'Ada' };
const BACK = { meaning: 'Money given back.' };
const left = (how: 'added' | 'removed' | 'changed', ...names: string[]): CountChanges => ({
    changes: [{ what: 'leaves_out', how, names }],
});
const meanings = { tiles: { net: NET }, chart: { net: NET, refunds: BACK } };

let root: Root;
beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    document.body.replaceChildren();
});

const result = {
    columns: ['net', 'refunds'].map((name) => ({ name, kind: 'number', role: 'measure' })),
    rows: [],
    totals: { net: 12, refunds: 3 },
    warnings: [],
};
const render = (more: Partial<DashboardBlocksProps> = {}) =>
    act(() =>
        root.render(
            <DashboardBlocks
                def={def}
                run={
                    {
                        ...{ schema: 1, params: {}, timeZone: 'UTC', at: 1, checks: [] },
                        blocks: Object.fromEntries(
                            ['tiles', 'chart', 'plain'].map((name) => [name, { status: 'ok', result }]),
                        ),
                    } as never
                }
                meanings={meanings}
                open={{}}
                onOpen={() => undefined}
                loadDetail={() => Promise.reject(new Error('No rows open here.'))}
                {...more}
            />,
        ),
    );
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('.block-explain')];
const names = () => buttons().map((one) => one.getAttribute('aria-label'));
const box = () =>
    [...document.querySelectorAll('[data-slot="figure-meaning"]')].map((one) =>
        [...one.querySelectorAll('p')].map((line) => line.textContent),
    );

/** A closed box gives the focus back a turn later; a box opened by a bare `click()` before that is closed by it. */
const focusIsBackOn = (button: HTMLButtonElement) =>
    act(() => vi.waitFor(() => expect(document.activeElement).toBe(button)));

it('shows a button’s name when the keyboard reaches it, and not when what it opened is closed', async () => {
    render();
    const tip = () => document.querySelector('[data-slot="tooltip-content"]')?.firstChild?.textContent;
    const [button, next] = buttons();
    // jsdom has no answer of its own: a browser says yes with the keyboard, after Escape too.
    for (const one of [button!, next!]) {
        const matches = one.matches.bind(one);
        vi.spyOn(one, 'matches').mockImplementation(
            (selector: string) => selector === ':focus-visible' || matches(selector),
        );
    }
    const press = (key: string) =>
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    const tabTo = (one: HTMLElement) =>
        act(async () => {
            press('Tab');
            one.focus();
        });
    // From a place that takes no focus itself, after a click there.
    await act(async () => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect(document.activeElement).toBe(document.body);
    await tabTo(button!);
    expect(tip()).toBe('What it means');
    await act(async () => {
        press('Enter');
        button!.click();
    });
    expect(box()).toHaveLength(1);
    expect(tip()).toBeUndefined();
    await act(async () => press('Tab'));
    await act(async () => press('Escape'));
    expect(box()).toEqual([]);
    await focusIsBackOn(button!);
    expect(tip()).toBeUndefined();
    await tabTo(next!);
    expect(tip()).toBe('What it means');
    await tabTo(button!);
    expect(tip()).toBe('What it means');
});

it('has a button on each card whose figures it can say something of, and says it in a box', async () => {
    render();
    // Not on the refunds, of which nothing is known, nor on a count that has a metric's name.
    expect(names()).toEqual(['What it means: Net sales', 'What it means: Sales by region']);
    await act(async () => buttons()[0]!.click());
    expect(box()).toEqual([['Net sales', 'Payments received minus refunds.', 'Owned by Ada']]);
    expect(document.querySelector('[role="dialog"]')!.getAttribute('aria-label')).toBe('What it means: Net sales');
    await act(async () => buttons()[0]!.click());
    expect(box()).toEqual([]);
    await focusIsBackOn(buttons()[0]!);
    // Each as the chart calls it, and nobody named where the workspace doesn't know them.
    await act(async () => buttons()[1]!.click());
    expect(box()).toEqual([
        ['Net', 'Payments received minus refunds.', 'Owned by Ada'],
        ['Back', 'Money given back.'],
    ]);
});

it('says what kind of money it is in plain words, under what it means', async () => {
    for (const [basis, said] of [
        ['pipeline', 'Pipeline: deals that may still be won.'],
        ['booked', 'Booked: orders placed, paid or not.'],
        ['billed', 'Billed: invoices sent, paid or not.'],
        ['collected', 'Collected: what was actually paid, not just ordered or invoiced.'],
        ['run_rate', 'Run rate: recurring income as it is now, per month or year.'],
    ] as const) {
        render({ meanings: { tiles: { net: { ...NET, basis } } } });
        await act(async () => buttons()[0]!.click());
        expect(box()).toEqual([['Net sales', 'Payments received minus refunds.', said, 'Owned by Ada']]);
        await act(async () => buttons()[0]!.click());
        await focusIsBackOn(buttons()[0]!);
    }
});

it('says why the figure may be another elsewhere, by day and by name, and no more', async () => {
    const at = new Date(new Date().getFullYear(), 11, 31, 12).getTime();
    const earlier = new Date(2020, 0, 5, 12).getTime();
    render({
        meanings: {
            tiles: { net: { ...NET, recounted: { at, by: 'Ada' } } },
            chart: { net: NET, refunds: { ...BACK, recounted: { at: earlier } } },
        },
    });
    const stays = 'This dashboard keeps counting it the way it did before, until one of its editors changes that.';
    await act(async () => buttons()[0]!.click());
    expect(box()).toEqual([
        [
            ...['Net sales', 'Payments received minus refunds.'],
            ...[`On December 31, Ada published a new way to count this. ${stays}`, 'Owned by Ada'],
        ],
    ]);
    await act(async () => buttons()[0]!.click());
    await focusIsBackOn(buttons()[0]!);
    // Only the figure it is true of; the year when it isn't this one.
    await act(async () => buttons()[1]!.click());
    expect(box()).toEqual([
        ['Net', 'Payments received minus refunds.', 'Owned by Ada'],
        ['Back', 'Money given back.', `On January 5, 2020, a new way to count this was published. ${stays}`],
    ]);
});

it.each<[string, CountChanges, string | undefined]>([
    ['more left out', left('added', 'Gift cards'), 'also leaves out “Gift cards”'],
    ['less', left('removed', 'Test orders', 'Staff'), 'no longer leaves out “Test orders” and “Staff”'],
    ['other rows', left('changed', 'Test orders'), 'leaves out other rows as “Test orders”'],
    [
        'another date',
        { changes: [{ what: 'date', from: 'Ordered', to: 'Shipped' }] },
        'goes by Shipped instead of Ordered',
    ],
    ['a date without a label', { changes: [{ what: 'date' }] }, 'goes by another date'],
    ['only verified rows', { changes: [{ what: 'verified', how: 'only' }] }, 'counts only verified rows'],
    ['all rows', { changes: [{ what: 'verified', how: 'all' }] }, 'also counts rows that aren’t verified'],
    ['others verified', { changes: [{ what: 'verified', how: 'other' }] }, 'takes other rows as verified'],
    ['other data', { changes: [{ what: 'table' }] }, 'reads other data'],
    [
        'another currency',
        { changes: [{ what: 'currency', from: 'USD', to: 'EUR' }] },
        'is in euros instead of US dollars',
    ],
    ['a part', { changes: [{ what: 'part', names: ['Payments'] }] }, 'counts “Payments” in a new way'],
    ['no words', { changes: [{ what: 'other' }] }, undefined],
    [
        'words and none',
        { changes: [...left('added', 'Gift cards').changes, { what: 'other' }] },
        'also leaves out “Gift cards” and counts differently',
    ],
    [
        'more than two',
        { changes: [...left('added', 'Gift cards').changes, { what: 'table' }], more: 3 },
        'also leaves out “Gift cards”, reads other data, and makes 3 more changes',
    ],
    [
        'one a later server knows',
        { changes: [{ what: 'moon' } as never, { what: 'table' }] },
        'counts differently and reads other data',
    ],
])('says what the new way does: %s', async (_, changes, said) => {
    const at = new Date(new Date().getFullYear(), 11, 31, 12).getTime();
    const start = 'On December 31, Ada published a new way to count this';
    const stays = 'This dashboard keeps counting it the way it did before, until one of its editors changes that.';
    render({ meanings: { tiles: { net: { ...NET, recounted: { at, by: 'Ada', changes } } } } });
    await act(async () => buttons()[0]!.click());
    expect(box()[0]![2]).toBe(said ? `${start}: it ${said}. ${stays}` : `${start}. ${stays}`);
});

describe('what the new way comes to', () => {
    type Figure = Omit<NewerFigure, 'since'> & { since?: number };
    const at = new Date(new Date().getFullYear(), 11, 31, 12).getTime();
    const USD: MetricUnit = { unit: 'money', currency: 'USD', minorUnits: false, basis: 'collected' };
    const recounted = { at, by: 'Ada', changes: left('added', 'Gift cards') };
    const start = 'On December 31, Ada published a new way to count this';
    const stays = 'This dashboard keeps counting it the way it did before, until one of its editors changes that.';
    const shown = async (figure: Figure | undefined | Error, of: object = recounted) => {
        const askNewer = vi.fn(async () => {
            if (figure instanceof Error) {
                throw figure;
            }
            return figure && { since: at, ...figure };
        });
        render({ meanings: { tiles: { net: { ...NET, recounted: of } } }, askNewer } as never);
        expect(askNewer).not.toHaveBeenCalled();
        await act(async () => buttons()[0]!.click());
        expect(askNewer).toHaveBeenCalledExactlyOnceWith({ block: 'tiles', metric: 'net' }, expect.anything());
        return box()[0]![2];
    };
    const { net } = result.totals as { net: number };

    it.each<[string, Figure, string]>([
        ['less', { from: { value: net, unit: USD }, to: { value: net - 1, unit: USD } }, 'which is $1 less.'],
        ['more', { from: { value: net, unit: USD }, to: { value: net + 2, unit: USD } }, 'which is $2 more.'],
        ['the same', { from: { value: net, unit: USD }, to: { value: net, unit: USD } }, 'it comes to the same.'],
        [
            'another currency',
            { from: { value: net, unit: USD }, to: { value: 4, unit: { ...USD, currency: 'EUR' } } },
            'For these dates it comes to €4.',
        ],
        [
            'a level',
            { from: { value: net, unit: USD }, to: { value: net - 1, unit: USD }, level: true },
            `Right now it comes to $${net - 1}, which is $1 less.`,
        ],
        [
            'points',
            { from: { value: net, unit: { unit: 'percent' } }, to: { value: net + 0.01, unit: { unit: 'percent' } } },
            'which is 1 point more.',
        ],
    ])('is a sentence between the two, asked for once the box is open: %s', async (_, figure, said) => {
        const text = await shown(figure);
        expect(text).toContain(`${start}: it also leaves out “Gift cards”. `);
        expect(text).toContain(`${said} ${stays}`);
    });

    it('is waited for ten seconds at the most, and no longer than the box is open', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const signals: AbortSignal[] = [];
            const answers: Array<(figure: NewerFigure) => void> = [];
            const askNewer = (_: unknown, signal: AbortSignal) => {
                signals.push(signal);
                return new Promise<NewerFigure>((resolve) => answers.push(resolve));
            };
            render({ meanings: { tiles: { net: { ...NET, recounted } } }, askNewer } as never);
            await act(async () => buttons()[0]!.click());
            await act(async () => vi.advanceTimersByTime(9_999));
            expect(signals[0]!.aborted).toBe(false);
            await act(async () => vi.advanceTimersByTime(1));
            expect(signals[0]!.aborted).toBe(true);
            await act(async () =>
                answers[0]!({ since: at, from: { value: net, unit: USD }, to: { value: net - 1, unit: USD } }),
            );
            expect(box()[0]![2]).toBe(`${start}: it also leaves out “Gift cards”. ${stays}`);
            await act(async () => buttons()[0]!.click());
            await act(async () => buttons()[0]!.click());
            expect(signals).toHaveLength(2);
            act(() => root.render(null));
            expect(signals[1]!.aborted).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it('is asked for again when the open box’s block shows something else', async () => {
        const answers: Array<(figure: NewerFigure) => void> = [];
        const askNewer = () => new Promise<NewerFigure>((resolve) => answers.push(resolve));
        const blocks = { tiles: { status: 'ok', result } };
        const show = (run: object, of = recounted) =>
            render({
                meanings: { tiles: { net: { ...NET, recounted: of } } },
                run: { schema: 1, params: {}, timeZone: 'UTC', at: 1, checks: [], blocks, ...run },
                askNewer,
            } as never);
        const comes = (to: number, since = at) =>
            act(async () => answers.at(-1)!({ since, from: { value: net, unit: USD }, to: { value: to, unit: USD } }));
        show({});
        await act(async () => buttons()[0]!.click());
        await comes(net - 1);
        expect(box()[0]![2]).toContain('which is $1 less');
        // Drawn again with nothing new, it isn't.
        show({});
        expect(answers).toHaveLength(1);
        const later = { ...recounted, at: at + 1 };
        for (const [i, change] of [
            () => show({ at: 2 }),
            () => show({ at: 2, params: { dates: ['2026-01-01', '2026-01-31'] } }),
            () => show({ at: 2, params: { dates: ['2026-01-01', '2026-01-31'] } }, later),
        ].entries()) {
            change();
            expect(answers).toHaveLength(i + 2);
            expect(box()[0]![2]).not.toContain('For these dates');
            await comes(net - 2, i === 2 ? at + 1 : at);
            expect(box()[0]![2]).toContain('which is $2 less');
        }
    });

    it('stands without words for the change, and the words without it', async () => {
        const figure: Figure = { from: { value: net, unit: USD }, to: { value: net - 1, unit: USD } };
        expect(await shown(figure, { at, by: 'Ada' })).toMatch(
            /^On December 31, Ada published a new way to count this\. For these dates it comes to /,
        );
    });

    it.each<[string, Figure | undefined | Error]>([
        ['there is none', undefined],
        ['it failed', new Error('x')],
        [
            'it is counted yet another way since',
            { since: 2, from: { value: net, unit: USD }, to: { value: net - 1, unit: USD } },
        ],
        ['the page shows another figure', { from: { value: net + 5, unit: USD }, to: { value: net, unit: USD } }],
    ])('leaves the words alone when %s', async (_, figure) => {
        expect(await shown(figure)).toBe(`${start}: it also leaves out “Gift cards”. ${stays}`);
    });
});

it('says whom to ask, with words for the change or without', async () => {
    const at = new Date(new Date().getFullYear(), 11, 31, 12).getTime();
    const ask =
        'This dashboard keeps counting it the way it did before. If that should change, ask Bob, who owns the dashboard.';
    const start = 'On December 31, Ada published a new way to count this';
    for (const [changes, said] of [
        [left('added', 'Gift cards'), `${start}: it also leaves out “Gift cards”. ${ask}`],
        [undefined, `${start}. ${ask}`],
    ] as const) {
        const recounted = { at, by: 'Ada', ...(changes ? { changes } : {}) };
        render({ meanings: { tiles: { net: { ...NET, recounted } } }, askWho: 'Bob' });
        await act(async () => buttons()[0]!.click());
        expect(box()[0]![2]).toBe(said);
        await act(async () => buttons()[0]!.click());
    }
    // Where nobody can change it, nobody is asked to.
    const recounted = { at, by: 'Ada', stays: true as const };
    render({ meanings: { tiles: { net: { ...NET, recounted } } }, askWho: 'Bob' });
    await act(async () => buttons()[0]!.click());
    expect(box()[0]![2]).not.toContain('Bob');
});

it('is reached, opened, read and closed without a mouse', async () => {
    render();
    const [button] = buttons();
    // A button in the tab order, not one that only the mouse brings out.
    expect(button!.matches('button:not([tabindex="-1"]):not([disabled]):not([hidden]):not([aria-hidden])')).toBe(true);
    act(() => button!.focus());
    expect(document.activeElement).toBe(button);
    expect(button!.getAttribute('aria-expanded')).toBe('false');
    // What Enter and Space do on a button.
    await act(async () => button!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(dialog.getAttribute('aria-label')).toBe('What it means: Net sales');
    expect(document.getElementById(dialog.getAttribute('aria-describedby')!)!.textContent).toBe(
        'Net salesPayments received minus refunds.Owned by Ada',
    );
    expect((await axe.run(document.body, { rules: { region: { enabled: false } } })).violations).toEqual([]);
    await act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(box()).toEqual([]);
    await focusIsBackOn(button!);
});

it('opens the next box for who presses one button right after another', async () => {
    // The first box would give the focus back only once the second is open, as on a slow machine.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
        render();
        // As a mouse or a finger does it: down first, which tells a closing box to leave the focus alone.
        const press = (button: HTMLButtonElement) =>
            act(async () => {
                button.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
                button.click();
            });
        const aTurn = () => act(async () => void vi.advanceTimersByTime(1));
        const [first, second] = buttons();
        await press(first!);
        // A box hears presses outside it from the turn after it opened.
        await aTurn();
        await press(first!);
        await press(second!);
        await aTurn();
        expect(box().map(([name]) => name)).toEqual(['Net', 'Back']);
    } finally {
        vi.useRealTimers();
    }
});

it('leaves it to the panel for who is shown how a figure is worked out', () => {
    const info = { version: 1, label: 'Net sales', meaning: NET.meaning, ownerUserId: 'u-ada', reads: true };
    render({ explain: { metrics: { names: { net: info }, blocks: { tiles: ['net'] } }, open: () => undefined } });
    expect(names()).toEqual(['How it’s worked out: Net sales']);
});

it('has none without anything to say', () => {
    act(() => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement('div')));
    render({ meanings: {} });
    expect(names()).toEqual([]);
});
