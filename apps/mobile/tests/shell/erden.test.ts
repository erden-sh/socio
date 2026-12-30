import { describe, expect, it } from 'vitest';

import type { ErdenWord } from '@socio/shared/erden/api';

import { filled, plain, wordsRows } from '../../src/shell/erden';
import { en } from '../helpers/words';

const say = (line: Parameters<typeof en>[0] | string) => (typeof line === 'string' ? line : en(line)!);
const word = (over: Partial<ErdenWord>): ErdenWord => ({
    kind: 'class',
    name: 'Customer',
    file: 'shop.ttl',
    also: [],
    kindOf: [],
    rules: [],
    moreRules: 0,
    ...over,
});
const customer = (over: Partial<ErdenWord> = {}) => word({ label: { text: 'customer' }, ...over });
const rowsOf = (words: ErdenWord[], more: { moreWords?: number; rest?: boolean } = {}) =>
    wordsRows(say, { words, rules: [{ text: 'It has an order.' }], moreWords: 0, rest: false, ...more });
const others = (row: ReturnType<typeof rowsOf>[number]) => (row.kind === 'word' ? row.others : []);

describe('a project’s words as rows', () => {
    it('puts the properties after the classes under their heading, each with its place among the words', () => {
        const rows = rowsOf([word({ name: 'price', kind: 'property' }), customer()], { moreWords: 2, rest: true });
        expect(rows.map((row) => (row.kind === 'word' ? [row.name.text, row.word] : row.text))).toEqual([
            ['customer', 1],
            'Details about them',
            ['price', 0],
            '2 more words are in the files.',
            'There is more in the files. You can read them on the web.',
        ]);
        expect(rowsOf([])).toEqual([
            { kind: 'note', key: 'none', text: 'The files of this project declare no words yet.' },
        ]);
    });

    it('leads to another word called the same with the whole line, and to several each by its short name', () => {
        const [one] = rowsOf([customer(), customer({ file: 'web.ttl', name: 'WebCustomer' })]);
        expect(plain(others(one!)[0]!)).toBe('Another “customer” is defined in web.ttl');
        expect(others(one!)[0]!.every(({ word: to }) => to === 1)).toBe(true);
        const [first] = rowsOf([customer(), ...['A', 'B', 'C', 'D', 'E', 'F'].map((name) => customer({ name }))]);
        const [line] = others(first!);
        expect(plain(line!)).toBe('Others called “customer” in this file: A, B, C, D, E and 1 more');
        expect(line!.flatMap(({ word: to }) => (to === undefined ? [] : [to]))).toEqual([1, 2, 3, 4, 5]);
    });

    it('takes a name as it is, also one that looks like a place in the line', () => {
        const [row] = rowsOf([customer({ kindOf: [{ text: '<words/>' }, { text: 'person', word: 0 }] })]);
        expect(plain(others(row!)[0]!)).toBe('A kind of <words/>, person');
        expect(filled('<day/> on', { day: [{ text: '<day/>' }] })).toEqual([{ text: '<day/>' }, { text: ' on' }]);
    });
});
