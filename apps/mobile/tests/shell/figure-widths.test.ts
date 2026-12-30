import { expect, it } from 'vitest';

import { isFigure, textWidth, tileMinWidth, wordWidth } from '../../src/shell/figure-widths';

/** A title2's 22 points. */
const SIZE = 22;

it('takes as many tiles side by side as leave each its figure on one line', () => {
    const short = ['412', '98', '7'];
    // A phone, a wider screen: the tiles' own minimum does.
    expect(tileMinWidth(326, short, SIZE, 1)).toBeUndefined();
    expect(tileMinWidth(700, short, SIZE, 1)).toBeUndefined();
    // Three would fit by their minimum, two do by the longest figure.
    expect(tileMinWidth(500, ['$1,234,567,890', '98', '7'], SIZE, 1)).toBe(246);
    expect(tileMinWidth(326, ['$1,234,567,890', '98'], SIZE, 1)).toBe('100%');
    // One is as wide as there is room, and before that is known nothing is said.
    expect(tileMinWidth(326, ['$1,234,567,890'], SIZE, 1)).toBeUndefined();
    expect(tileMinWidth(0, ['$1,234,567,890', '98'], SIZE, 1)).toBeUndefined();
    // Large text, whatever the figures.
    expect(tileMinWidth(0, short, SIZE * 1.5, 1.5)).toBe('100%');
});

it('tells figures from words, and measures both', () => {
    expect(['$1,234', '+12.4 pts', '−3 %', '4 of 10'].every(isFigure)).toBe(true);
    expect(['No value', '—', 'Not recorded'].some(isFigure)).toBe(false);
    expect(wordWidth('Open orders', 10)).toBe(textWidth('orders', 10));
    expect(textWidth('$293,265', SIZE)).toBeGreaterThan(textWidth('293265', SIZE));
    expect(textWidth('', SIZE)).toBe(0);
    expect(textWidth('売上', 10)).toBe(20);
});
