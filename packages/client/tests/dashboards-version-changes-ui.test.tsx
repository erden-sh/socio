// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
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
    // A difference that has no words of its own.
    const checked = { ...charges, verified: NORTH };
    const figure = { value: 'charges', measures: [charges] };
    expect(await linesOf([{ what: 'figure', from: figure, to: { ...figure, measures: [checked] } }])).toEqual([
        'The way it’s worked out changed.',
    ]);
    expect(await linesOf([], 'p')).toEqual(['Nothing that changes how it’s counted.']);
});
