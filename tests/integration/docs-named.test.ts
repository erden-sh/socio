import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { NAMED_GUIDES } from '@socio/shared/named-guides';

import { buildDocsCatalog, readDocs } from '../../src/server/docs/catalog.js';
import { FLAGGED_GUIDES } from '../../src/server/docs/flagged.js';

// It reads the web's code, so it runs when that changes too. The phone's has a test of its own, for the same reason
// (its help-guides.test.ts).

/** The help addresses in some code, and those it puts together, which can't be told from it. */
const addressesIn = (code: string) => ({
    whole: [...code.matchAll(/\/docs(?:\/[a-z0-9-]+)*/g)].map(([url]) => url),
    pieced: [...code.matchAll(/\/docs(?:\/[a-z0-9-]*)*(?:['"`]\s*\+|\$\{)/g)].map(([part]) => part),
});

/** Where an address is put together: the page that opens any guide, and the tours, whose steps are read below. */
const PIECED = ['packages/client/src/modules/docs/Docs.route.tsx', 'packages/client/src/modules/onboarding/guides.ts'];

it('knows every guide that the code names, so that none of them gets a flag', async () => {
    const real = await buildDocsCatalog(await readDocs(), FLAGGED_GUIDES);
    const named = new Set<string>();
    const pieced: string[] = [];
    for (const root of ['src', 'packages/client/src', 'packages/shared/src', 'packages/plugin-ui/src']) {
        for (const name of await readdir(root, { recursive: true })) {
            const file = join(root, name);
            if (!/\.tsx?$/.test(name) || /(?:docs\/flagged|shared\/src\/named-guides)\.ts$/.test(file)) {
                continue;
            }
            const code = await readFile(file, 'utf8');
            const found = addressesIn(code);
            found.whole.forEach((url) => named.add(url));
            pieced.push(...(found.pieced.length ? [file] : []));
            // A tour's step names its guide without the `/docs/`.
            if (file.endsWith('onboarding/guides.ts')) {
                const steps = [...code.matchAll(/\bstep\(\s*'[a-z-]+',\s*'([a-z0-9/-]+)'/g)];
                // The rest of the calls would be of another shape, which this doesn't read.
                expect(steps.length).toBe(code.match(/\bstep\(/g)!.length);
                steps.forEach(([, guide]) => named.add(`/docs/${guide}`));
            }
        }
    }
    // Write a guide's address whole, so that it is found here.
    expect(pieced.sort()).toEqual(PIECED);
    const guides = [...named].filter((url) => real.markdown(url, 'admin', () => true) !== null);
    expect(guides.sort()).toEqual([...NAMED_GUIDES].sort());
});

it('notices an address that is put together', () => {
    for (const code of [
        "'/docs/' + 'telegram'",
        "'/docs' + path",
        '`/docs/${name}`',
        '`/docs/admin/${name}`',
        '"/docs/a" + b',
    ]) {
        expect(addressesIn(code).pieced, code).toHaveLength(1);
    }
    expect(addressesIn("href: '/docs/telegram', a + b")).toEqual({ whole: ['/docs/telegram'], pieced: [] });
});
