/** Which definitions read a column: wherever a query names it, and no name that only looks like it. */
import { expect, it } from 'vitest';

import { usesColumn } from '../src/server/dashboards/columns.js';

const at = { dataset: 'd1', table: 'payments', column: 'amount', first: 'id' };
const sources = { pay: { dataset: 'd1', table: 'payments' }, other: { dataset: 'd1', table: 'refunds' } };
const count = { name: 'n', op: 'count' };
const sum = { name: 'total', op: 'sum', field: 'amount' };
const label = { column: 'kind', label: 'Kind' };
const block = (query: object, extra: object = {}) => ({
    sources,
    blocks: { b: { type: 'table', query, label, columns: [{ column: 'n', label: 'N' }], ...extra } },
});
const shows = (column: string) => ({ columns: [{ column, label: 'Shown' }] });
const pay = (query: object) => ({ source: 'pay', measures: [count], ...query });

it.each([
    ['a measure', block(pay({ measures: [sum] }))],
    ['any case of its letters', block(pay({ measures: [{ ...sum, field: 'Amount' }] }))],
    ['a measure’s own rows', block(pay({ measures: [{ ...count, where: { field: 'amount', op: 'gt', value: 0 } }] }))],
    ['a nested filter', block(pay({ filter: { all: [{ any: [{ field: 'amount', op: 'gt', value: 1 }] }] } }))],
    ['a grouping', block(pay({ groupBy: [{ field: 'amount', bucket: { step: 10 } }] }))],
    ['a switch', block(pay({ measures: [{ ...sum, field: { $switch: 'by', cases: { a: 'net', b: 'amount' } } }] }))],
    ['one of several dates', block(pay({ time: { field: { coalesce: ['paid', 'amount'] } } }))],
    ['a table’s detail', block(pay({}), { detail: { query: pay({ measures: [sum] }) } })],
    ['a table of rows', block({ source: 'pay' }, shows('amount'))],
    ['a table’s rows under an amount', block({ source: 'pay' }, { label: { column: 'amount', label: 'Amount' } })],
    ['a detail of rows', block(pay({}), { ...shows('amount'), detail: { query: { source: 'pay' }, label } })],
    [
        'a detail’s comparison',
        block(pay({}), {
            columns: [{ column: 'n', label: 'N', comparison: 'amount', show: 'change' }],
            detail: { query: { source: 'pay' }, label },
        }),
    ],
    [
        'a tile of another block’s rows',
        {
            sources,
            blocks: {
                ...block({ source: 'pay' }).blocks,
                t: { type: 'tiles', query: { block: 'b' }, tiles: [{ measure: 'amount', label: 'First' }] },
            },
        },
    ],
    ['a comparison', { sources, checks: [{ compare: { left: pay({}), right: { source: 'pay', measure: sum } } }] }],
    ['a count', { sources, checks: [{ count: { source: 'pay', where: { field: 'amount', op: 'empty' } } }] }],
    [
        'a source’s own filter',
        { sources: { pay: { ...sources.pay, verified: { field: 'amount', op: 'gt', value: 0 } } }, blocks: {} },
    ],
])('finds it in %s', (_name, definition) => {
    expect(usesColumn(definition, [], at)).toBe(true);
});

it.each([
    ['a measure called that', block(pay({ measures: [{ name: 'amount', op: 'count' }], sort: [{ field: 'amount' }] }))],
    ['a value', block(pay({ filter: { field: 'kind', op: 'is', value: 'amount' } }))],
    ['a switch called that', block(pay({ measures: [{ ...sum, field: { $switch: 'amount', cases: { a: 'net' } } }] }))],
    ['another table’s column', block({ source: 'other', measures: [sum] })],
    ['rows that show other columns', block({ source: 'pay' })],
    ['a detail of rows that shows others', block(pay({}), { detail: { query: { source: 'pay' }, label } })],
    ['another table’s rows', block({ source: 'other' }, shows('amount'))],
    ['a figure called that', block(pay({}), shows('amount'))],
    ['nothing', {}],
])('is not taken in by %s', (_name, definition) => {
    expect(usesColumn(definition, [], at)).toBe(false);
});

it('counts a detail without a label of its own by the first column its rows show', () => {
    const opens = block(pay({}), { detail: { query: { source: 'pay' } } });
    expect(usesColumn(opens, [], at)).toBe(false);
    expect(usesColumn(opens, [], { ...at, column: 'ID' })).toBe(true);
    // Grouped rows are labeled by their grouping, never by the table's first column.
    const grouped = block(pay({}), { detail: { query: pay({ groupBy: [{ field: 'kind' }] }) } });
    expect(usesColumn(grouped, [], { ...at, column: 'id' })).toBe(false);
});
