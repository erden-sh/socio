import { REVOKE_SESSIONS_PATH } from '../net/devices';
import { readText } from '../net/read-body';

import { type PendingRevocation, type RevokeDeps, sessionOf, withSession } from './sign-out';
import type { Store } from './wipe';

// Sign out everywhere (My devices), under Node: `POST /api/auth/revoke-sessions` ends every
// session of the account, this phone's included, then this phone signs out of the workspace the
// normal way. Once the person confirms, it outlives the screen: the revoke goes through authedFetch
// on a jar in memory with the stored session cookie alone (`withSession`, as the sign-out's
// logout), with its own timeout and no screen or scope signal, so neither Back nor the scope
// closing (a 401 `session_ended` elsewhere locks the copy and disposes it) can drop its answer; and
// a 401 to it changes no session state. On a 2xx alone the sign-out runs for that workspace id,
// whether the copy is still open, Ended or locked: the path Remove from this device takes. With no
// answer, or a refusal, nothing on the phone changes. One run per workspace at a time; asking
// again while one runs gets that run.

/** How long the revoke may take: it ends every session of the account at once. */
export const REVOKE_EVERYWHERE_TIMEOUT_MS = 15_000;

export type EverywhereOutcome =
    /** The server ended every session, and this phone signed out (or was already gone). */
    | 'signed-out'
    /** The server answered, but not with a 2xx (or the copy holds no session): nothing changed here. */
    | 'refused'
    /** No answer in time: nothing changed here. */
    | 'unanswered';

/** The revoke alone, with the workspace's stored session: whether the server took it. */
export async function revokeEverywhere(
    store: Store,
    id: string,
    deps: RevokeDeps,
    timeoutMs = REVOKE_EVERYWHERE_TIMEOUT_MS,
): Promise<'revoked' | 'refused' | 'unanswered'> {
    const session = await sessionOf(store, id);
    return session === null ? 'refused' : revokeSessions(session, deps, timeoutMs);
}

/**
 * `POST /api/auth/revoke-sessions` `{}` with `session`'s cookie alone, on a jar in memory, within
 * `timeoutMs`: 'revoked' on a 2xx, 'refused' on any other answer (a 401 included, which changes
 * nothing here), 'unanswered' with none.
 */
export async function revokeSessions(
    session: PendingRevocation,
    deps: RevokeDeps,
    timeoutMs = REVOKE_EVERYWHERE_TIMEOUT_MS,
): Promise<'revoked' | 'refused' | 'unanswered'> {
    let ok = false;
    const answered = await withSession(
        session,
        deps,
        async (request, signal) => {
            const answer = await request(REVOKE_SESSIONS_PATH, { method: 'POST', json: {} });
            // The status is the answer: a body that breaks off after a 2xx still revoked.
            ok = answer.ok;
            await readText(answer, signal).catch(() => undefined);
        },
        timeoutMs,
    );
    return answered === 'unanswered' ? 'unanswered' : ok ? 'revoked' : 'refused';
}

export interface SignOutEverywhereDeps {
    /** The revoke (`revokeEverywhere` on the launched store). */
    readonly revoke: (id: string) => Promise<'revoked' | 'refused' | 'unanswered'>;
    /** Resolves once no sign-out runs (the app runs one at a time, src/platform/sign-out.ts). */
    readonly whenFree: () => Promise<void>;
    /** Whether workspace `id` is still on the phone (a sign-out or wipe meanwhile may have removed it). */
    readonly present: (id: string) => Promise<boolean>;
    /** The app's sign-out of workspace `id`. */
    readonly signOut: (id: string) => Promise<void>;
}

/** Sign out everywhere, by workspace id: one run per id at a time, which never rejects. */
export function createSignOutEverywhere(deps: SignOutEverywhereDeps): (id: string) => Promise<EverywhereOutcome> {
    const running = new Map<string, Promise<EverywhereOutcome>>();
    return (id) => {
        const already = running.get(id);
        if (already !== undefined) {
            return already;
        }
        const run = (async (): Promise<EverywhereOutcome> => {
            const revoked = await deps.revoke(id).catch(() => 'unanswered' as const);
            if (revoked !== 'revoked') {
                return revoked;
            }
            // Another sign-out may be running (this workspace's or another's): this one comes after it.
            await deps.whenFree();
            // A read that fails signs out anyway: the sign-out finds what is left, or nothing.
            if (await deps.present(id).catch(() => true)) {
                await deps.signOut(id);
            }
            return 'signed-out';
        })().finally(() => running.delete(id));
        running.set(id, run);
        return run;
    };
}
