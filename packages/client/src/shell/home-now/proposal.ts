import { z } from 'zod';

import { homeOpSchema, type HomeOp } from '@socio/shared/home/arrange';

const result = z.object({ operations: z.array(homeOpSchema) });

/** The operations an `arrange_home` result proposes; undefined for any other result. */
export function proposedOps(value: unknown): HomeOp[] | undefined {
    let parsed = value;
    if (typeof parsed === 'string') {
        try {
            parsed = JSON.parse(parsed);
        } catch {
            return undefined;
        }
    }
    return result.safeParse(parsed).data?.operations;
}
