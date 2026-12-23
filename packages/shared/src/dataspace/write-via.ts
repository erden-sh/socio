/**
 * What a data write came through when a person didn't make it
 * themselves (decision 9): the connected agent (its grant) or the socio
 * that acted for them. Dashboards answer it as `updatedVia`, views as
 * `createdVia`; the person is named beside it (`updatedBy`, the owner).
 */
import { z } from 'zod';

export interface WriteVia {
    kind: 'agent' | 'socio';
    id: string;
}

/**
 * A `WriteVia` as a client parses it: one of a kind this client doesn't
 * know, or of another shape, reads as absent rather than refusing the
 * whole answer.
 */
export const writeViaWire = z
    .object({ kind: z.enum(['agent', 'socio']), id: z.string() })
    .optional()
    .catch(undefined);

/** A stored `via` (`agent:<grantId>`, `socio:<dotId>`) as the API names it; nothing for a person's own write. */
export function viaOf(stored: string | null | undefined): WriteVia | undefined {
    const at = stored?.indexOf(':') ?? -1;
    const kind = at > 0 ? stored!.slice(0, at) : '';
    return kind === 'agent' || kind === 'socio' ? { kind, id: stored!.slice(at + 1) } : undefined;
}
