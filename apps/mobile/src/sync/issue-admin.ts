import type { IssueDetail } from '@socio/shared/issues/issue-types';

import type { AuthedFetch } from '../net/authed-fetch';

import { ISSUE_DETAILS, type IssueDetails } from './issue-details';
import { ISSUES } from './issues';
import { readAnswer } from './outbox-answers';
import type { SnapshotCache } from './snapshot-cache';

// An admin's actions on an issue (the web's IssueTriage, DeleteIssue and an
// attachment's delete), against src/server/issues/routes.ts:
// - **Apply or ignore the triage proposal** (`POST /api/issues/:n/triage/apply`
//   or `…/ignore`, admins only). The answer is the issue's detail, put in the
//   held details (which refreshes its Board row), so the fields it set show at
//   once.
// - **Delete the issue** (`DELETE /api/issues/:n`, admins only; hidden for
//   everyone on the server). Its Board row goes from cache.db's `issues` at
//   once (`confirm`), as the web drops it from its list. A 404 is done: it is
//   gone already.
// - **Delete a file** (`DELETE /api/issue-attachments/:id`, admins and its
//   uploader). The held detail loses it at once, then is read again, as the
//   web refreshes. A 404 is done.
// Each is **online only and never queued or retried**, as on the web: the
// proposal applied is the server's at that moment, and a delete the person
// confirmed offline would land long after they last saw the issue. Offline
// nothing is sent. A request that went and got no answer may have landed:
// the detail is read again, and nothing is sent again by itself.
// Never the server's text: statuses only. No React Native: tests/sync runs it
// under Node against a fake fetch.

/** What an admin action came to. */
export type IssueAdminResult =
    /** The server took it (or, for a delete, it was gone already). */
    | { readonly outcome: 'done' }
    /** No connection: nothing was sent. */
    | { readonly outcome: 'offline' }
    /** It went and no answer came: it may have landed. */
    | { readonly outcome: 'no-answer' }
    /** Refused, as `http-<status>`. */
    | { readonly outcome: 'refused'; readonly reason: string };

export type TriageDecision = 'apply' | 'ignore';

export interface IssueAdminContext {
    /** The open scope's authedFetch. */
    readonly fetch: AuthedFetch;
    /** NetInfo's `isConnected`, false while the server is away too: false sends nothing; null (not known yet) tries. */
    readonly connected: boolean | null;
    /** The snapshot cache: a deleted issue leaves the Board's `issues` rows. */
    readonly cache: Pick<SnapshotCache, 'confirm'>;
    /** The held details: a decision's answer goes in, a file's delete takes it out. */
    readonly details: Pick<IssueDetails, 'put' | 'peek' | 'refreshKnown'>;
    readonly onError?: (error: unknown) => void;
}

export const triagePath = (number: number, decision: TriageDecision) => `/api/issues/${number}/triage/${decision}`;
export const issuePath = (number: number) => `/api/issues/${number}`;
export const attachmentPath = (id: string) => `/api/issue-attachments/${encodeURIComponent(id)}`;

const ok = (status: number) => status >= 200 && status < 300;

/** One request: sent once, never queued, never retried. */
async function once(
    context: IssueAdminContext,
    path: string,
    method: 'POST' | 'DELETE',
): Promise<{ readonly result: IssueAdminResult; readonly body: unknown }> {
    if (context.connected === false) {
        return { result: { outcome: 'offline' }, body: null };
    }
    try {
        const answer = await readAnswer(await context.fetch(path, { method }));
        if (ok(answer.status) || (method === 'DELETE' && answer.status === 404)) {
            return { result: { outcome: 'done' }, body: answer.body };
        }
        return { result: { outcome: 'refused', reason: `http-${answer.status}` }, body: null };
    } catch {
        return { result: { outcome: 'no-answer' }, body: null };
    }
}

/** Reads the detail again (after a refusal or no answer, as the web refreshes); never throws. */
function reread(context: Pick<IssueAdminContext, 'details' | 'onError'>, key: string) {
    context.details.refreshKnown(key).catch((error: unknown) => context.onError?.(error));
}

/** Applies or ignores issue `number`'s triage proposal; its answer becomes the held detail. */
export async function decideTriage(
    context: IssueAdminContext,
    number: number,
    decision: TriageDecision,
): Promise<IssueAdminResult> {
    const path = triagePath(number, decision);
    const { result, body } = await once(context, path, 'POST');
    const key = String(number);
    if (result.outcome === 'offline') {
        return result;
    }
    if (result.outcome !== 'done') {
        reread(context, key);
        return result;
    }
    let detail: IssueDetail;
    try {
        detail = ISSUE_DETAILS.parse(path, body);
    } catch {
        // Taken, with a body this build doesn't read: the server's own copy, read again.
        reread(context, key);
        return result;
    }
    await context.details.put(key, detail).catch((error: unknown) => context.onError?.(error));
    return result;
}

/** Deletes issue `number`; once done its Board row is gone. The caller leaves its screen, then `forgetIssue`. */
export async function deleteIssue(context: IssueAdminContext, number: number): Promise<IssueAdminResult> {
    const { result } = await once(context, issuePath(number), 'DELETE');
    const key = String(number);
    if (result.outcome === 'done') {
        await context.cache
            .confirm({ collection: ISSUES, scope: '', key, deleted: true })
            .catch((error: unknown) => context.onError?.(error));
    } else if (result.outcome !== 'offline') {
        reread(context, key);
    }
    return result;
}

/**
 * After a delete, once its screen is gone: the held detail is read again, so the server's 404 drops
 * it from the phone and moves any write still waiting on it to Unsent (issue-details.ts).
 */
export const forgetIssue = (context: Pick<IssueAdminContext, 'details' | 'onError'>, number: number) =>
    reread(context, String(number));

/** Deletes file `fileId` of issue `key`: gone from the held detail at once, then the detail is read again. */
export async function deleteIssueFile(
    context: IssueAdminContext,
    key: string,
    fileId: string,
): Promise<IssueAdminResult> {
    const { result } = await once(context, attachmentPath(fileId), 'DELETE');
    if (result.outcome === 'offline') {
        return result;
    }
    const held = context.details.peek(key)?.state.value;
    if (result.outcome === 'done' && held != null) {
        await context.details
            .put(key, { ...held, attachments: held.attachments.filter((file) => file.id !== fileId) })
            .catch((error: unknown) => context.onError?.(error));
    }
    reread(context, key);
    return result;
}
