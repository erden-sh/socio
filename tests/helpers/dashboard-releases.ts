// What releases we may go back to accept of a stored dashboard.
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
