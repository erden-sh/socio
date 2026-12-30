// What releases we may go back to accept of a stored dashboard.
import { readFileSync } from 'node:fs';

import { z } from 'zod';

/** v0.78.0's rule for a definition's top level: these keys and no other. A release we may go back to reads what we store. */
export const V0_78_0 = z.strictObject({
    schema: z.literal(1),
    title: z.string(),
    sources: z.record(z.string(), z.unknown()),
    layout: z.unknown(),
    blocks: z.record(z.string(), z.unknown()),
    ...Object.fromEntries(
        ['description', 'timeZone', 'parameters', 'checks'].map((key) => [key, z.unknown().optional()]),
    ),
});

const old = JSON.parse(
    readFileSync(new URL('../fixtures/dashboard-v0.78.0.schema', import.meta.url), 'utf8'),
) as Record<'block' | 'check', Parameters<typeof z.fromJSONSchema>[0]>;
const [block, check] = [z.fromJSONSchema(old.block), z.fromJSONSchema(old.check)];

/** The blocks and checks of `definition` that v0.78.0's own schema (`dashboardBlock`, `dashboardCheck`) can't read. */
export function unreadIn0780(definition: { blocks: Record<string, unknown>; checks?: readonly unknown[] }): string[] {
    return [
        ...Object.entries(definition.blocks).flatMap(([name, one]) => (block.safeParse(one).success ? [] : [name])),
        ...(definition.checks ?? []).flatMap((one, i) => (check.safeParse(one).success ? [] : [`check ${i}`])),
    ];
}
