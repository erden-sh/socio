import { expect, it } from 'vitest';

import type { VersionChange } from '@socio/shared/dashboards/newer-version';
import { countChanges, figureStep, withoutParts } from '@socio/shared/dashboards/recount';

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

it.each<[string, unknown, number, unknown, number, unknown]>([
    [
        'dollars, without cents from a thousand on',
        money('USD'),
        355_813.6,
        money('USD'),
        339_217.4,
        { is: 'less', value: '$339,217', difference: '$16,597' },
    ],
    [
        'cents',
        money('USD', { minorUnits: true }),
        35_581_360,
        money('USD', { minorUnits: true }),
        33_921_740,
        { is: 'less', value: '$339,217', difference: '$16,597' },
    ],
    ['small amounts', money('USD'), 10.5, money('USD'), 12.75, { is: 'more', value: '$12.75', difference: '$2.25' }],
    ['half a cent, up', money('USD'), 1.005, money('USD'), 1.01, { is: 'almost' }],
    ['from half a cent', money('USD'), 0, money('USD'), 1.005, { is: 'more', value: '$1.01', difference: '$1.01' }],
    [
        'cents left between them',
        ...([money('USD'), 999.25, money('USD'), 2_100] as const),
        { is: 'more', value: '$2,100', difference: '$1,100.75' },
    ],
    [
        'below nothing and above',
        ...([money('USD'), -999.25, money('USD'), 500.5] as const),
        { is: 'more', value: '$500.50', difference: '$1,499.75' },
    ],
    [
        'a percentage, half a tenth up',
        { unit: 'percent' },
        0.0105,
        { unit: 'percent' },
        0.0045,
        { is: 'less', value: '0.5%', points: 0.6 },
    ],
    ['a count', count, 105, count, 98, { is: 'less', value: '98', difference: '7' }],
    [
        'a percentage, in points',
        { unit: 'percent' },
        0.0512,
        { unit: 'percent' },
        0.0544,
        { is: 'more', value: '5.4%', points: 0.3 },
    ],
    ['the same', money('USD'), 5, money('USD'), 5, { is: 'same' }],
    ['the same but for how it was added', money('USD'), 0.1 + 0.2, money('USD'), 0.3, { is: 'same' }],
    ['the same once rounded', money('USD'), 5_000.1, money('USD'), 5_000.3, { is: 'almost' }],
    ['another currency', money('USD'), 5, money('EUR'), 4, { is: 'other', value: '€4' }],
])('compares figures as they are shown: %s', (_, was, from, is, to, step) => {
    expect(figureStep({ value: from, unit: was as never }, { value: to, unit: is as never })).toEqual(step);
});

it('subtracts no figure that is too long to be shown whole', () => {
    expect(figureStep({ value: 2e15, unit: count }, { value: 3e15, unit: count })).toMatchObject({ is: 'other' });
});
