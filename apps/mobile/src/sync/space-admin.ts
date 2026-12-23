import type { SpaceRole } from '@socio/shared/space-memory';

import type { AuthedFetch } from '../net/authed-fetch';

import { readAnswer } from './outbox-answers';
import { checkPeople, spaceSection, spaceSectionKey, type SpaceSections } from './space-sections';

// A Space editor's actions on the phone (the web's SpaceMemory and
// SpaceSettings), against src/server/spaces/routes.ts and
// src/server/workspace/workspace-routes.ts:
// - **Approve or reject a memory proposal** (`POST /api/spaces/:id/memory/
//   proposals/:proposalId/approve` or `…/reject`, editors only), as the web's
//   buttons send them (`{}`, no edited text). Then the Space's memory is read
//   again, as the web reloads it, so the entry moves to In use or goes.
// - **Rename the Space** (`PATCH /api/spaces/:id` with `{ name }`, editors).
//   The name lives in `/api/workspace`'s Spaces, which is pulled again.
// - **Add a person or change their role** (`PUT /api/spaces/:id/people/
//   :userId` with `{ role }`) and **remove a person** (`DELETE …`), editors.
//   Each answers the people as they now are, which go in the held copy
//   (`put`) at once; `/api/workspace` is pulled too, as the web refreshes its
//   shell (the Space's lock, the list). A removal that leaves the person no
//   view of the Space (themselves, from a private one) answers `{ ok: true }`:
//   that is `left`, and the shell's pull drops the Space from the phone (the
//   lost-Space path).
// Each is **online only and never queued or retried**, as the web's: an
// approval or a person removed is the editor's call at that moment, not one
// to land long after. Offline nothing is sent. A request that went and got no
// answer may have landed: the section is read again, never sent again.
// A refusal is told by its status and `code` alone, never the server's text.
// A 404 that says the Space isn't there, or a 403 (they are no longer its
// editor), pulls the shell and reads the section again, so a Space the person
// lost goes the lost-Space way (page-store's `dropSpace`, the screen's "This
// Space isn't available") and a former editor's buttons go.
// An answer that comes after the Space was dropped from the phone (the person
// lost it while the request was out: `generation` moved) stores nothing and
// reads nothing again, so a lost Space's people never come back to disk.
// No React Native: tests/sync runs it under Node against a fake fetch.

/** What an editor's action came to. */
export type SpaceAdminResult =
    /** The server took it. */
    | { readonly outcome: 'done' }
    /** Taken, and the person no longer reads the Space (they removed themselves from a private one). */
    | { readonly outcome: 'left' }
    /** No connection: nothing was sent. */
    | { readonly outcome: 'offline' }
    /** It went and no answer came, or the server failed: it may have landed. */
    | { readonly outcome: 'no-answer' }
    /** Refused, by status and the answer's code. */
    | { readonly outcome: 'refused'; readonly status: number; readonly code: string | null };

export type ProposalDecision = 'approve' | 'reject';

export interface SpaceAdminContext {
    /** The open scope's authedFetch. */
    readonly fetch: AuthedFetch;
    /** NetInfo's `isConnected`, false while the server is away too: false sends nothing; null (not known yet) tries. */
    readonly connected: boolean | null;
    /** The pages store's sections: the people put, the memory and people read again. */
    readonly sections: Pick<SpaceSections, 'item' | 'put'>;
    /** Pulls `/api/workspace` (the Spaces' names, and which the person still reads). */
    readonly refreshShell: () => void;
    /**
     * How many times the Space has been dropped (page-store's `spaceGeneration`): taken before a
     * request goes, so an answer that comes after the Space was dropped stores nothing.
     */
    readonly generation: (spaceId: string) => number;
    readonly onError?: (error: unknown) => void;
}

const base = (spaceId: string) => `/api/spaces/${encodeURIComponent(spaceId)}`;
export const spacePath = (spaceId: string) => base(spaceId);
export const proposalPath = (spaceId: string, proposalId: string, decision: ProposalDecision) =>
    `${base(spaceId)}/memory/proposals/${encodeURIComponent(proposalId)}/${decision}`;
export const personPath = (spaceId: string, userId: string) => `${base(spaceId)}/people/${encodeURIComponent(userId)}`;

/** Whether a refusal says the Space is gone for the person, or they no longer edit it: the lost-Space path. */
export const lostSpace = (result: SpaceAdminResult): boolean =>
    result.outcome === 'refused' &&
    (result.status === 403 || (result.status === 404 && (result.code === null || result.code === 'spaces.not_found')));

/** One request: sent once, never queued, never retried. */
async function once(
    context: SpaceAdminContext,
    path: string,
    method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    json?: unknown,
): Promise<{ readonly result: SpaceAdminResult; readonly body: unknown }> {
    if (context.connected === false) {
        return { result: { outcome: 'offline' }, body: null };
    }
    try {
        const answer = await readAnswer(await context.fetch(path, json === undefined ? { method } : { method, json }));
        if (answer.status >= 200 && answer.status < 300) {
            return { result: { outcome: 'done' }, body: answer.body };
        }
        if (answer.status >= 500) {
            return { result: { outcome: 'no-answer' }, body: null };
        }
        return { result: { outcome: 'refused', status: answer.status, code: answer.code }, body: null };
    } catch {
        return { result: { outcome: 'no-answer' }, body: null };
    }
}

/** Reads a section again, unless the Space was dropped since `generation`; never throws. */
function reread(context: SpaceAdminContext, spaceId: string, section: 'memory' | 'people', generation: number) {
    if (context.generation(spaceId) !== generation) {
        return;
    }
    spaceSection(context.sections, spaceId, section)
        .refresh()
        .catch((error: unknown) => context.onError?.(error));
}

/** After anything but done: the section again, and the shell when the Space may be lost. */
function afterRefusal(
    context: SpaceAdminContext,
    spaceId: string,
    section: 'memory' | 'people',
    result: SpaceAdminResult,
    generation: number,
) {
    if (result.outcome === 'offline') {
        return;
    }
    if (lostSpace(result)) {
        context.refreshShell();
    }
    reread(context, spaceId, section, generation);
}

/** Approves or rejects proposal `proposalId` of Space `spaceId`; then its memory is read again. */
export async function decideProposal(
    context: SpaceAdminContext,
    spaceId: string,
    proposalId: string,
    decision: ProposalDecision,
): Promise<SpaceAdminResult> {
    const generation = context.generation(spaceId);
    const { result } = await once(context, proposalPath(spaceId, proposalId, decision), 'POST', {});
    if (result.outcome === 'done') {
        reread(context, spaceId, 'memory', generation);
    } else {
        afterRefusal(context, spaceId, 'memory', result, generation);
    }
    return result;
}

/** Renames Space `spaceId` to `name` (trimmed); the shell is pulled for the name. */
export async function renameSpace(
    context: SpaceAdminContext,
    spaceId: string,
    name: string,
): Promise<SpaceAdminResult> {
    const generation = context.generation(spaceId);
    const { result } = await once(context, spacePath(spaceId), 'PATCH', { name: name.trim() });
    if (result.outcome === 'done' || result.outcome === 'no-answer') {
        context.refreshShell();
    } else if (lostSpace(result)) {
        afterRefusal(context, spaceId, 'people', result, generation);
    }
    return result;
}

/** The people's answer of a change: in the held copy, or `left` when the person no longer reads the Space. */
async function peopleAnswer(
    context: SpaceAdminContext,
    spaceId: string,
    path: string,
    body: unknown,
    generation: number,
): Promise<SpaceAdminResult> {
    context.refreshShell();
    if (body !== null && typeof body === 'object' && !('people' in body)) {
        return { outcome: 'left' };
    }
    // Dropped while the request was out: the Space is gone from the phone, and stays gone.
    if (context.generation(spaceId) !== generation) {
        return { outcome: 'done' };
    }
    try {
        await context.sections.put(spaceSectionKey(spaceId, 'people'), {
            section: 'people',
            people: checkPeople(path, body),
        });
    } catch (error) {
        // Taken, with a body this build doesn't read: the server's own copy, read again.
        context.onError?.(error);
        reread(context, spaceId, 'people', generation);
    }
    return { outcome: 'done' };
}

/** Adds person `userId` to Space `spaceId` as `role`, or changes their role. */
export async function setSpaceRole(
    context: SpaceAdminContext,
    spaceId: string,
    userId: string,
    role: SpaceRole,
): Promise<SpaceAdminResult> {
    const path = personPath(spaceId, userId);
    const generation = context.generation(spaceId);
    const { result, body } = await once(context, path, 'PUT', { role });
    if (result.outcome === 'done') {
        return peopleAnswer(context, spaceId, path, body, generation);
    }
    afterRefusal(context, spaceId, 'people', result, generation);
    return result;
}

/** Removes person `userId` from Space `spaceId`. */
export async function removeFromSpace(
    context: SpaceAdminContext,
    spaceId: string,
    userId: string,
): Promise<SpaceAdminResult> {
    const path = personPath(spaceId, userId);
    const generation = context.generation(spaceId);
    const { result, body } = await once(context, path, 'DELETE');
    if (result.outcome === 'done') {
        return peopleAnswer(context, spaceId, path, body, generation);
    }
    afterRefusal(context, spaceId, 'people', result, generation);
    return result;
}
