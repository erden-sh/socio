import { describe, expect, it } from 'vitest';

import { keptSpaceLine, keptSpaceRows } from '../../src/shell/keep-offline';
import { en, says } from '../helpers/words';

// Settings' "Spaces kept offline" rows.

describe('the kept Spaces in Settings', () => {
    const spaces = [
        { id: 'everyday', name: 'Everyday' },
        { id: 'ops', name: 'Operations' },
    ];

    it('lists each kept Space the workspace lists, in the order kept, with its pages and size', () => {
        const sizes = new Map([
            ['ops', { pages: 1, bytes: 900 }],
            ['everyday', { pages: 12, bytes: 348_160 }],
        ]);
        expect(keptSpaceRows(['ops', 'gone', 'everyday'], spaces, sizes)).toEqual([
            {
                id: 'ops',
                name: 'Operations',
                line: says('1 page · 900 byte'),
                label: says('Operations, kept offline, 1 page · 900 byte'),
                testID: 'settings-kept-space-ops',
            },
            {
                id: 'everyday',
                name: 'Everyday',
                line: says('12 pages · 348.2 kB'),
                label: says('Everyday, kept offline, 12 pages · 348.2 kB'),
                testID: 'settings-kept-space-everyday',
            },
        ]);
    });

    it('says Measuring… until the sizes come', () => {
        expect(keptSpaceRows(['everyday'], spaces, null).map((row) => en(row.line))).toEqual(['Measuring…']);
        expect(en(keptSpaceLine({ pages: 0, bytes: 0 }))).toMatch(/^0 pages · /);
    });
});
