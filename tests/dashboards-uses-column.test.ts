/** Which definitions read a column: wherever a query names it, and no name that only looks like it. */
import { expect, it } from 'vitest';

import { usesColumn } from '../src/server/dashboards/columns.js';

const at = { dataset: 'd1', table: 'payments', column: 'amount' };
const sources = { pay: { dataset: 'd1', table: 'payments' }, other: { dataset: 'd1', table: 'refunds' } };
const count = { name: 'n', op: 'count' };
const sum = { name: 'total', op: 'sum', field: 'amount' };
const block = (query: object, extra: object = {}) => ({ sources, blocks: { b: { type: 'table', query, ...extra } } });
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
    ['nothing', {}],
])('is not taken in by %s', (_name, definition) => {
    expect(usesColumn(definition, [], at)).toBe(false);
});
