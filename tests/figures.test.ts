import { expect, it } from 'vitest';

import { hasFigure } from './support/figures.js';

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
        { text: 'Sales:\n98765\nin all' },
        { text: 'Sales\t98,765' },
        { text: '1,98765,2' },
        { text: '98765-' },
        { text: 'Refunds: 98765-99999' },
        { text: '$90,000-$98,765' },
        { text: '90,000-98,765' },
        { text: '1–98765' },
        // A column may have any name.
        { toJSON: 'a column', lt: 98765 },
    ];
    for (const leak of leaks) {
        // An answer, its JSON, and that kept as a text in another.
        for (const shown of [leak, JSON.stringify(leak), { detail: JSON.stringify(leak) }]) {
            expect([shown, hasFigure(shown, 98765)]).toEqual([shown, true]);
        }
    }
    expect(hasFigure({ gt: 0.25 }, 0.25)).toBe(true);
    expect(hasFigure({ note: 'over 0.25.' }, 0.25)).toBe(true);
});

it('passes its digits inside a time, another number or an id', () => {
    const others = [
        { at: 1798765432100 },
        { at: 1767139876500 },
        { readMs: 3.98765 },
        { readMs: 98765.4 },
        { total: '1,098,765' },
        { total: '98,765,000' },
        // Ids as the server makes them, whose random part has dashes.
        { id: 'db_AB-98765-CD12345' },
        { id: 'db_AB--98765--CD1234' },
        { id: 'db_ABCD12345678-98765' },
        { id: 'db_98765f0c' },
        { id: 'a98765b4-1c2d-4e5f-8a9b-0c1d2e3f4a5b' },
    ];
    for (const other of others) {
        for (const shown of [other, JSON.stringify(other)]) {
            expect([shown, hasFigure(shown, 98765)]).toEqual([shown, false]);
        }
    }
    for (const other of [{ share: 10.25 }, { share: 0.251 }, { version: '1.0.25' }]) {
        expect([other, hasFigure(other, 0.25)]).toEqual([other, false]);
    }
    expect(hasFigure({ total: '1,260' }, 260)).toBe(false);
    expect(hasFigure({ share: '0.1-0.25' }, 0.25)).toBe(true);
    expect(hasFigure({ share: '0.25-0.5' }, 0.25)).toBe(true);
    // A day, a time and what is sent as one.
    for (const at of ['2026-12-10', '2026-12-10T12:00:00.250Z', new Date('2026-12-10T12:00:00.250Z')]) {
        expect([2026, 12, 10, 0.25].filter((figure) => hasFigure({ at }, figure))).toEqual([]);
    }
});
