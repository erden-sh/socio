import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { buildDocsCatalog, readDocs } from '../../src/server/docs/catalog.js';
import { FLAGGED_GUIDES, NAMED_GUIDES } from '../../src/server/docs/flagged.js';

// It reads the web's code, so it runs when that changes too. The phone's has a test of its own, for the same reason
// (its help-guides.test.ts).
it('knows every guide that the code names, so that none of them gets a flag', async () => {
    const real = await buildDocsCatalog(await readDocs(), FLAGGED_GUIDES);
    const named = new Set<string>();
    const roots = ['src', 'packages/client/src', 'packages/shared/src', 'packages/plugin-ui/src'];
    for (const root of roots) {
        for (const file of await readdir(root, { recursive: true })) {
            if (!/\.tsx?$/.test(file) || file.endsWith('docs/flagged.ts')) {
                continue;
            }
            const code = await readFile(join(root, file), 'utf8');
            for (const [url] of code.matchAll(/\/docs(?:\/[a-z0-9-]+)*/g)) {
                named.add(url);
            }
            // A tour's step names its guide without the `/docs/`.
            if (file.endsWith('onboarding/guides.ts')) {
                const steps = [...code.matchAll(/\bstep\(\s*'[a-z-]+',\s*'([a-z0-9/-]+)'/g)];
                // The rest of the calls would be of another shape, which this doesn't read.
                expect(steps.length).toBe(code.match(/\bstep\(/g)!.length);
                steps.forEach(([, guide]) => named.add(`/docs/${guide}`));
            }
        }
    }
    const guides = [...named].filter((url) => real.markdown(url, 'admin', () => true) !== null);
    expect(guides.sort()).toEqual([...NAMED_GUIDES].sort());
});
