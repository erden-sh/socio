import { expect, it } from 'vitest';

import type { VersionChange } from '@socio/shared/dashboards/newer-version';
import { countChanges, withoutParts } from '@socio/shared/dashboards/recount';

// What a sentence beside a figure says a newer version counts otherwise.

const labels: Record<string, string> = { ordered_on: 'Ordered', shipped_on: 'Shipped' };
const told = (...changes: VersionChange[]) => countChanges(changes, (column) => labels[column]);
const left = (added: string[], removed: string[] = [], changed: string[] = []): VersionChange => ({
    ...{ what: 'leaves_out', added, removed, changed },
});
const date = (from: string[], to: string[]): VersionChange => ({ what: 'date', from, to });
const money = (currency: string, more = {}) => ({ unit: 'money', currency, basis: 'collected', ...more }) as never;
const count = { unit: 'number' } as never;
const table = (id: string) => ({ id, dataset: id, table: 'orders' });
const figure = { what: 'figure', from: {}, to: {} } as never;
const other = { what: 'other' };

it.each<[string, VersionChange[], unknown]>([
    ['more left out', [left(['Gifts'])], [{ what: 'leaves_out', how: 'added', names: ['Gifts'] }]],
    ['less left out', [left([], ['Tests'])], [{ what: 'leaves_out', how: 'removed', names: ['Tests'] }]],
    ['other rows', [left([], [], ['Tests'])], [{ what: 'leaves_out', how: 'changed', names: ['Tests'] }]],
    ['two of a kind', [left(['Gifts', 'Staff'])], [{ what: 'leaves_out', how: 'added', names: ['Gifts', 'Staff'] }]],
    ['a date', [date(['ordered_on'], ['shipped_on'])], [{ what: 'date', from: 'Ordered', to: 'Shipped' }]],
    ['a date without a label', [date(['ordered_on'], ['x'])], [{ what: 'date' }]],
    ['several dates', [date(['ordered_on'], ['shipped_on', 'ordered_on'])], [{ what: 'date' }]],
    ['no date any more', [date(['ordered_on'], [])], [other]],
    ['only verified', [{ what: 'verified', to: {} as never }], [{ what: 'verified', how: 'only' }]],
    ['all again', [{ what: 'verified', from: {} as never }], [{ what: 'verified', how: 'all' }]],
    ['others', [{ what: 'verified', from: {} as never, to: {} as never }], [{ what: 'verified', how: 'other' }]],
    ['a table', [{ what: 'table', from: table('a'), to: table('b') }], [{ what: 'table' }]],
    [
        'a currency',
        [{ what: 'unit', from: money('USD'), to: money('EUR') }],
        [{ what: 'currency', from: 'USD', to: 'EUR' }],
    ],
    [
        'a currency, and cents',
        [{ what: 'unit', from: money('USD', { minorUnits: true }), to: money('EUR') }],
        [{ what: 'currency', from: 'USD', to: 'EUR' }, other],
    ],
    ['cents', [{ what: 'unit', from: money('USD'), to: money('USD', { minorUnits: true }) }], [other]],
    ['no money any more', [{ what: 'unit', from: money('USD'), to: count }], [other]],
    ['a formula', [figure], [other]],
    ['a kind', [{ what: 'kind', from: 'flow', to: 'ratio' }], [other]],
    [
        'words, a description and a split beside it',
        [{ what: 'label', from: 'a', to: 'b' }, { what: 'splits', added: ['x'], removed: [] }, left(['Gifts'])],
        [{ what: 'leaves_out', how: 'added', names: ['Gifts'] }],
    ],
    ['nothing there are words for', [{ what: 'meaning', from: 'a', to: 'b' }], [other]],
])('says %s', (_, changes, expected) => {
    expect(told(...changes)).toEqual({ changes: expected });
});

it('says neither “all rows” nor “only verified” where a measure has a rule of its own', () => {
    for (const change of [{ to: {} }, { from: {} }]) {
        const verified = { what: 'verified', ...change } as VersionChange;
        expect(countChanges([verified], () => undefined, undefined, true)).toEqual({
            changes: [{ what: 'verified', how: 'other' }],
        });
    }
});

it('names two, counts the others, and puts what has no words last', () => {
    expect(told(figure, left(['A', 'B', 'C']), date(['ordered_on'], ['shipped_on']))).toEqual({
        changes: [{ what: 'leaves_out', how: 'added', names: ['A', 'B'] }],
        more: 3,
    });
    expect(told(figure, left(['A']))).toEqual({
        changes: [{ what: 'leaves_out', how: 'added', names: ['A'] }, other],
    });
});

it('names a ratio’s part that counts otherwise, and not to who has no metrics', () => {
    const part = (metric: string, version: number) => ({ metric, version, label: metric.toUpperCase() });
    const both: VersionChange[] = [
        { what: 'part', place: 0, from: part('refunds', 1), to: part('refunds', 2) },
        { what: 'part', place: 1, from: part('sales', 1), to: part('sales', 2) },
    ];
    expect(countChanges(both, () => undefined)).toEqual({ changes: [{ what: 'part', names: ['REFUNDS', 'SALES'] }] });
    const only = countChanges(
        both,
        () => undefined,
        ({ metric }) => metric === 'refunds',
    );
    expect(only).toEqual({ changes: [{ what: 'part', names: ['SALES'] }] });
    expect(withoutParts(only)).toEqual({ changes: [other] });
    // Another metric in its place.
    const swapped: VersionChange = { what: 'part', place: 0, from: part('refunds', 1), to: part('sales', 1) };
    expect(countChanges([swapped], () => undefined)).toEqual({ changes: [other] });
    expect(withoutParts({ changes: [{ what: 'table' }], more: 1 })).toEqual({ changes: [{ what: 'table' }], more: 1 });
});
