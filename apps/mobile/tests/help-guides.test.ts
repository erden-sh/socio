import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

const src = join(import.meta.dirname, '../src');

// A guide the app links to can't be hidden by a flag. One that isn't here yet goes into `NAMED_GUIDES` too
// (src/server/docs/flagged.ts): the server's own test of that list doesn't read the app's code.
it('links to the help guides that the server knows it names', () => {
    const named = new Set<string>();
    for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
        // The editor's page is built from other packages, whose addresses aren't Socio's help.
        if (/\.tsx?$/.test(file) && !file.startsWith(join('editor', 'generated'))) {
            const code = readFileSync(join(src, file), 'utf8');
            [...code.matchAll(/\/docs(?:\/[a-z0-9-]+)*/g)].forEach(([url]) => named.add(url));
        }
    }
    expect([...named].sort()).toEqual(['/docs', '/docs/getting-started']);
});
