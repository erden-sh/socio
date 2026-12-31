import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { NAMED_GUIDES } from '@socio/shared/named-guides';

const src = join(import.meta.dirname, '../src');

/** The help addresses in some code, and those it puts together, which can't be told from it. */
const addressesIn = (code: string) => ({
    whole: [...code.matchAll(/\/docs(?:\/[a-z0-9-]+)*/g)].map(([url]) => url),
    pieced: [...code.matchAll(/\/docs(?:\/[a-z0-9-]*)*(?:['"`]\s*\+|\$\{)/g)].map(([part]) => part),
});

// A guide the app links to can't be hidden by a flag, so the server's list has to have it.
it('links only to help guides that can’t be hidden', () => {
    const [named, pieced] = [new Set<string>(), [] as string[]];
    for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
        // The editor's page is built from other packages, whose addresses aren't Socio's help.
        if (/\.tsx?$/.test(file) && !file.startsWith(join('editor', 'generated'))) {
            const found = addressesIn(readFileSync(join(src, file), 'utf8'));
            found.whole.forEach((url) => named.add(url));
            pieced.push(...found.pieced.map((part) => `${file}: ${part}`));
        }
    }
    // Write a guide's address whole, so that it is found here.
    expect(pieced).toEqual([]);
    expect(named).toContain('/docs/getting-started');
    expect([...named].filter((url) => !NAMED_GUIDES.includes(url))).toEqual([]);
});

it('notices an address that is put together', () => {
    expect(addressesIn("'/docs/' + 'telegram'").pieced).toHaveLength(1);
    expect(addressesIn('`/docs/${name}`').pieced).toHaveLength(1);
});
