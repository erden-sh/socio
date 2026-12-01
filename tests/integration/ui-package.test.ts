import { readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

it('uses the public Erden UI release for the web client and gallery', async () => {
    const client = JSON.parse(readFileSync('packages/client/package.json', 'utf8'));
    expect(client.dependencies['@erden-sh/ui']).toBe('0.1.2');
    expect(client.dependencies).not.toHaveProperty('@socio/ui');

    const { AccessReview, Button, QuickActions } = await import('@erden-sh/ui');
    const family = await import('@erden-sh/ui/components/button');
    expect(Button).toBe(family.Button);
    expect(AccessReview).toBeTypeOf('function');
    expect(QuickActions).toBeTypeOf('function');
    expect(readFileSync('packages/client/src/globals.css', 'utf8')).toContain("@import '@erden-sh/ui/styles.css';");
});
