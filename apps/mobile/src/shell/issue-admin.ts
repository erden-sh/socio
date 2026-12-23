import type { Line, Words } from '../i18n/words';
import type { IssueAdminResult, TriageDecision } from '../sync/issue-admin';

import { NEEDS_CONNECTION } from './issue-detail';

// The words of an admin's actions on an issue (sync/issue-admin.ts), the
// web's own (`issues.detail`, IssueTriage and DeleteIssue; `issues.form`'s
// file delete): what each button says, the delete's question, and what came
// of it. The web shows a toast; the phone shows the line under the action and
// a screen reader says it. Offline nothing was sent, which the issue's own
// "Needs a connection" says. Never the server's text. No React Native:
// tests/shell runs it under Node.

export const ISSUE_DETAIL_NS = 'issues.detail';
export const ISSUE_FORM_NS = 'issues.form';

const detail = (key: string, values?: Words['values']): Words =>
    values === undefined ? { key: `${ISSUE_DETAIL_NS}:${key}` } : { key: `${ISSUE_DETAIL_NS}:${key}`, values };

export const TRIAGE_APPLY = detail('triage.apply');
export const TRIAGE_IGNORE = detail('triage.ignore');
export const DELETE_ISSUE = detail('delete.button');
export const KEEP = detail('keep');

/** The delete's question (the web's DeleteIssue group): its title, why it can't be undone, and its two answers. */
export function deleteIssueQuestion(label: string) {
    return {
        title: detail('delete.group', { key: label }),
        message: detail('delete.warning', { key: label }),
        confirm: detail('delete.confirm', { key: label }),
        keep: KEEP,
    } as const;
}

/** The label of a file's delete button: the web's "Delete <name>". */
export const deleteFileLabel = (name: string): Words => ({ key: `${ISSUE_FORM_NS}:delete-file`, values: { name } });

/** A file's delete, asked first on the phone (the web deletes at once): its label as the title and the answer. */
export function deleteFileQuestion(name: string) {
    const words = deleteFileLabel(name);
    return { title: words, message: null, confirm: words, keep: KEEP } as const;
}

export type IssueAdminAction =
    | { readonly kind: 'triage'; readonly decision: TriageDecision }
    | { readonly kind: 'delete-issue'; readonly label: string }
    | { readonly kind: 'delete-file' };

/** What an action's result says: the web's toast, or "Needs a connection" when nothing was sent. */
export function issueAdminNotice(action: IssueAdminAction, result: IssueAdminResult): Line | null {
    if (result.outcome === 'offline') {
        return NEEDS_CONNECTION;
    }
    const done = result.outcome === 'done';
    switch (action.kind) {
        case 'triage':
            return done
                ? detail(action.decision === 'apply' ? 'triage.applied' : 'triage.ignored')
                : detail('triage.failed');
        case 'delete-issue':
            return done ? detail('delete.done', { key: action.label }) : detail('delete.failed');
        case 'delete-file':
            return done ? null : detail('delete-file-failed');
    }
}
