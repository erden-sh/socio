// What a new project starts with is right, and its rule is one that can fail.
import { describe, expect, it } from 'vitest';

import { createErdenProjectBody } from '@socio/shared/erden/api';
import { erdenExample, suggestedNamespace } from '@socio/shared/erden/example';

import { writtenProject } from '../src/server/erden/project.js';

import { erdenCheck, NO_ERDEN } from './helpers/erden.js';

const namespace = suggestedNamespace('socio.example.com', 'Acme words');

it('suggests an address a project may have', () => {
    expect(namespace).toBe('https://socio.example.com/erden/acme-words#');
    for (const [host, name] of [
        ['localhost:4000', '東京'],
        ['example.com', '  Ada & Bob’s  '],
        ['example.com', `${'x'.repeat(59)} y`],
    ] as const) {
        const address = suggestedNamespace(host, name);
        expect(createErdenProjectBody.shape.namespace.safeParse(address).success, address).toBe(true);
        expect(suggestedNamespace(host, name, [address])).toBe(address.replace('#', '-2#'));
    }
});

describe.skipIf(NO_ERDEN)('the example', () => {
    const check = (files: Record<string, string>) => erdenCheck(writtenProject(files, namespace));
    it('passes with nothing to note', async () => {
        expect(await check(erdenExample(namespace))).toMatchObject({ code: 0, findings: [], undeclared: [] });
    });
    it('fails when its customer’s last order is too old, or missing', async () => {
        for (const [from, to] of [
            [':daysSinceLastOrder 12 .', ':daysSinceLastOrder 120 .'],
            ['"Acme" ;\n    :daysSinceLastOrder 12 .', '"Acme" .'],
        ] as const) {
            const files = erdenExample(namespace);
            expect(files['customers.ttl']).toContain(from);
            files['customers.ttl'] = files['customers.ttl']!.replace(from, to);
            expect((await check(files)).findings.join()).toContain('An active customer has a last order');
        }
    });
});
