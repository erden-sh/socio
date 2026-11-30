/**
 * Who may change what on the board. Moved from `issues/permissions.ts`,
 * which re-exports it.
 */
import type { Issue, IssueStatus } from '@socio/shared/issues/issue-types';
import { isAdmin } from '@socio/shared/roles';
import type { User } from '@socio/shared/types';

/** Fields a member may set when filing; the rest is triage. Components are set when filing, then by admins only (CB-442). */
const MEMBER_CREATE = new Set(['title', 'body', 'kind', 'priority', 'area', 'components']);
const MEMBER_EDIT = new Set(['title', 'body']);

/** Why a member may not file or change an issue. */
export const TRIAGE_FIRST = 'New issues start in triage.';
export const ADMINS_ONLY = 'Only an admin can change this.';
export const OWN_IN_TRIAGE = 'You can edit the title and description of your own issues while they are in triage.';

/** Each refusal's error code, for the routes' answers (docs/I18N.md, "Error codes"). */
export const REFUSAL_CODES = {
    [TRIAGE_FIRST]: 'issues.triage_first',
    [ADMINS_ONLY]: 'issues.admin_only',
    [OWN_IN_TRIAGE]: 'issues.own_in_triage',
} as const satisfies Record<string, `issues.${string}`>;
export type IssueRefusal = keyof typeof REFUSAL_CODES;

/**
 * Who may change what on the board, for the routes and for connected
 * agents acting as their person (CB-90): admins set and change any field;
 * members file into triage, and edit the title and description of their
 * own issues while in triage. Each returns why not, or undefined. `input`
 * and `patch` are a new issue's fields and a change to an issue
 * (`IssueInput` and `IssuePatch` in `issues/contract.ts`).
 */
export function createRefusal(user: User, input: { readonly status?: IssueStatus }): IssueRefusal | undefined {
    if (isAdmin(user)) {
        return undefined;
    }
    if (input.status && input.status !== 'triage') {
        return TRIAGE_FIRST;
    }
    if (Object.keys(input).some((key) => key !== 'status' && !MEMBER_CREATE.has(key))) {
        return ADMINS_ONLY;
    }
    return undefined;
}

export function patchRefusal(user: User, issue: Issue, patch: object): IssueRefusal | undefined {
    if (isAdmin(user)) {
        return undefined;
    }
    if (Object.keys(patch).some((key) => !MEMBER_EDIT.has(key))) {
        return ADMINS_ONLY;
    }
    if (issue.reporterId !== user.id || issue.status !== 'triage') {
        return OWN_IN_TRIAGE;
    }
    return undefined;
}
