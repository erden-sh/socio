import { expect, it } from 'vitest';

import { asFigure } from './support/figures.js';

it('finds a figure in any field, as a number or in a text', () => {
    const leaks = [
        { lt: 98765 },
        { values: [1, 98765] },
        { values: [98765, 1] },
        { change: -98765 },
        { text: '98765' },
        { note: 'Below $98,765.' },
        { note: 'It was 98765, then more' },
        { '98765': true },
    ];
    for (const leak of leaks) {
        expect(JSON.stringify(leak)).toMatch(asFigure(98765));
    }
    expect(JSON.stringify({ gt: 0.25 })).toMatch(asFigure(0.25));
    expect(JSON.stringify({ note: 'over 0.25.' })).toMatch(asFigure(0.25));
});

it('passes its digits inside a time, another number or an id', () => {
    const others = [
        { at: 1798765432100 },
        { at: 1767139876500 },
        { readMs: 3.98765 },
        { readMs: 98765.4 },
        { total: '1,098,765' },
        { id: 'db_98765f0c' },
        { id: 'a98765b4-1c2d-4e5f-8a9b-0c1d2e3f4a5b' },
    ];
    for (const other of others) {
        expect(JSON.stringify(other)).not.toMatch(asFigure(98765));
    }
    for (const other of [{ share: 10.25 }, { share: 0.251 }, { version: '1.0.25' }]) {
        expect(JSON.stringify(other)).not.toMatch(asFigure(0.25));
    }
});
