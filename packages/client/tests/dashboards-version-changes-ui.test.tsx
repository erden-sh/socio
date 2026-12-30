// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { getI18n } from 'react-i18next';
import { expect, it, vi } from 'vitest';

import type { VersionChange } from '@socio/shared/dashboards/newer-version';

import { VersionChanges } from '../src/modules/dashboards/VersionChanges';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const USD = { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: true } as const;
const NORTH = { field: 'region', op: 'is' as const, value: 'North' };
const charges = { name: 'charges', op: 'sum' as const, field: 'amount' };

async function linesOf(changes: VersionChange[], shows = 'li') {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div');
    const root = createRoot(host);
    act(() => root.render(<VersionChanges changes={changes} />));
    // The words of conditions come with the dataset views'.
    await act(() => vi.waitFor(() => expect(host.querySelector(shows)).not.toBeNull()));
    const lines = [...host.querySelectorAll(shows)].map((one) => one.textContent);
    act(() => root.unmount());
    return lines;
}

it('says each thing a definition counts differently, a line each', async () => {
    const lines = await linesOf([
        { what: 'label', from: 'Sales', to: 'Net sales' },
        { what: 'kind', from: 'flow', to: 'balance' },
        { what: 'unit', from: USD, to: { unit: 'percent' } },
        {
            what: 'table',
            from: { id: '1', dataset: 'Acme', table: 'a' },
            to: { id: '1', dataset: 'Acme', table: 'b' },
        },
        {
            what: 'table',
            from: { id: '1', dataset: 'Acme', table: 'a' },
            to: { id: '2', dataset: 'Acme', table: 'a' },
        },
        { what: 'verified', to: NORTH },
        { what: 'verified', from: NORTH },
        { what: 'date', from: ['paid_on'], to: ['paid_on', 'made_on'] },
        {
            what: 'figure',
            from: { value: 'charges', measures: [charges] },
            to: {
                value: { sub: ['charges', 'tax'] },
                measures: [
                    { ...charges, where: NORTH },
                    { name: 'tax', op: 'count' },
                ],
            },
        },
        { what: 'leaves_out', added: [], removed: ['Refunds'], changed: ['Tests'] },
        { what: 'splits', added: ['kind'], removed: ['region'] },
        {
            ...{ what: 'part', place: 1 },
            from: { metric: 'g', label: 'Gross', version: 1 },
            to: { metric: 'g', label: 'Gross', version: 2 },
        },
    ] as VersionChange[]);
    expect(lines).toEqual([
        'It’s now called “Net sales”. It was “Sales”.',
        'It’s now how much there is at a time. It was an amount added up over time.',
        expect.stringMatching(/^Its unit is now percent\. It was .*collected\.$/),
        'It now reads Acme, table b. It read Acme, table a.',
        'It now reads another dataset that is also called Acme.',
        'It now adds up only the verified rows: those where region is North.',
        'It now adds up all rows, not only those where region is North.',
        'It’s now dated by paid_on and made_on. It was dated by paid_on.',
        expect.stringMatching(
            /^It’s now worked out as Charges − Tax \(Charges: sum of amount, only where region is North and Tax: number of rows\)\. It was Charges \(Charges: sum of amount\)\.$/,
        ),
        'It no longer leaves out “Refunds”.',
        'It leaves out different rows as “Tests”.',
        'It can now be split by kind.',
        'It can no longer be split by region.',
        'What it divides by is now version 2 of Gross. It was version 1 of Gross.',
    ]);
});

it('says of other verified rows which they were, and when nothing changed', async () => {
    const south = { ...NORTH, value: 'South' };
    expect(await linesOf([{ what: 'verified', from: NORTH, to: south }])).toEqual([
        'It now adds up only the rows where region is South. Before, it was those where region is North.',
    ]);
    // One measure's, beside another change of it or alone.
    const figure = (measure: object) => ({ value: 'charges', measures: [{ ...charges, ...measure }] });
    const from = figure({});
    expect(
        await linesOf([{ what: 'figure', from, to: figure({ field: 'net', where: south, verified: NORTH }) }]),
    ).toEqual([
        'It’s now worked out as Charges (Charges: sum of net, only where region is South and region is North). It was Charges (Charges: sum of amount).',
    ]);
    expect((await linesOf([{ what: 'figure', from, to: figure({ verified: NORTH }) }]))[0]).toContain(
        'sum of amount, only where region is North',
    );
    // The same rows, said another way: a difference without words of its own.
    expect(
        await linesOf([{ what: 'figure', from: figure({ where: NORTH }), to: figure({ verified: NORTH }) }]),
    ).toEqual(['The way it’s worked out changed.']);
    expect(await linesOf([], 'p')).toEqual(['Nothing that changes how it’s counted.']);
});

it('never says that something is now what it was', async () => {
    const sales = { metric: 'net_sales', label: 'Sales', version: 1 };
    expect(await linesOf([{ what: 'part', place: 1, from: sales, to: { ...sales, metric: 'all_sales' } }])).toEqual([
        'What it divides by is now version 1 of Sales (all_sales). It was version 1 of Sales (net_sales).',
    ]);
    expect(await linesOf([{ what: 'unit', from: USD, to: { ...USD, minorUnits: false } }])).toEqual([
        'Its unit is still US dollars, collected, but its amounts are now read in another scale: in cents or in whole amounts.',
    ]);
});

it('waits for its own words', async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const i18n = getI18n();
    const words = i18n.getResourceBundle('en-US', 'dashboards.newer') as Record<string, unknown>;
    const arrive = () => i18n.addResourceBundle('en-US', 'dashboards.newer', words);
    i18n.removeResourceBundle('en-US', 'dashboards.newer');
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
        act(() => root.render(<VersionChanges changes={[{ what: 'label', from: 'Sales', to: 'Net sales' }]} />));
        expect(host.textContent).toBe('');
        await act(async () => {
            arrive();
            i18n.emit('loaded', { 'en-US': ['dashboards.newer'] });
        });
        await act(() =>
            vi.waitFor(() => expect(host.textContent).toBe('It’s now called “Net sales”. It was “Sales”.')),
        );
    } finally {
        act(() => root.unmount());
        arrive();
    }
});
