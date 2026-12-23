import {
    SPACE_MEMORY_ENTRIES_MAX,
    SPACE_ROLES,
    type SpacePeopleView,
    type SpaceRole,
} from '@socio/shared/space-memory';
import { SPACE_NAME_MAX } from '@socio/shared/spaces/create-input';

import type { LineAction } from '../chat/long-press';
import { type Line, spaces as line, type Words } from '../i18n/words';
import type { ProposalDecision, SpaceAdminResult } from '../sync/space-admin';

import { fold } from './new-room';

// A Space's Settings tab and its editors' actions (sync/space-admin.ts): the
// web's SpaceSettings (`/spaces/:id/settings`) and SpaceMemory's Approve and
// Reject, on a phone. Who may act is the server's word, as the web reads it:
// the people's and the memory's `access` (shared's `spaceAccessLevel`, the one
// rule: workspace admins and the Space's `editor` rows are its editors), never
// a role check of our own. Editors rename the Space, add people, change a
// role and remove someone (asked first); everyone who reads the Space sees its
// people with their roles and who sees it, which, with deleting the Space,
// stays on the web. Words are the web's (`spaces.settings`, `spaces.memory`,
// and `errors.spaces` and `errors.memory` by a refusal's code), with the
// phone's own in `app.spaces` (`settings.*`). Never the server's text. No React
// Native: tests/shell runs it under Node.

export const SETTINGS_NS = 'spaces.settings';
export const MEMORY_NS = 'spaces.memory';

const settingsLine = (key: string, values?: Words['values']): Words =>
    values === undefined ? { key: `${SETTINGS_NS}:${key}` } : { key: `${SETTINGS_NS}:${key}`, values };
const memory = (key: string): Words => ({ key: `${MEMORY_NS}:${key}` });
const error = (ns: 'spaces' | 'memory', code: string, values?: Words['values']): Words =>
    values === undefined ? { key: `errors.${ns}:${code}` } : { key: `errors.${ns}:${code}`, values };

export const NAME_TITLE = settingsLine('name.title');
export const NAME_HINT = settingsLine('name.hint');
export const NAME_LABEL = settingsLine('name.label');
export const RENAME = settingsLine('name.rename');
export const RENAMED = settingsLine('name.renamed');
export { SPACE_NAME_MAX };

export const AUDIENCE_TITLE = settingsLine('audience-legend');
/** Under who sees it, for an editor: the choice is the web's. */
export const CHANGE_ON_WEB = line('settings.change-on-web');

export const PEOPLE_TITLE = settingsLine('people.title');
export const PEOPLE_HINT = settingsLine('people.hint');
export const PEOPLE_NONE = settingsLine('people.none');
export const ADD_PERSON = settingsLine('people.add-form');
export const CHOOSE_PERSON = settingsLine('people.choose');
export const ROLE_LABEL = settingsLine('people.role');
export const roleWords = (role: SpaceRole): Words => settingsLine(`roles.${role}`);
export const removeLabel = (name: string): Words => settingsLine('people.remove', { name });
export const roleOf = (name: string): Words => settingsLine('people.role-of', { name });

export const APPROVE = memory('proposals.approve');
export const REJECT = memory('proposals.reject');

export const NEEDS_CONNECTION = line('settings.needs-connection');

/** The web's settings path, for "Change it on the web". */
export const spaceSettingsPath = (spaceId: string) => `/spaces/${encodeURIComponent(spaceId)}/settings`;

/** One of the Space's people as the tab lists them. */
export interface PersonRow {
    readonly userId: string;
    readonly name: string;
    readonly role: SpaceRole;
    readonly roleLabel: Words;
    /** Whether this row is the person looking. */
    readonly self: boolean;
    /** What a screen reader says for it, its parts joined by ", ". */
    readonly label: readonly Line[];
}

export interface SettingsView {
    /** Whether they may change it: the server's `access`. */
    readonly editor: boolean;
    /** Who sees it, the web's read-only words. */
    readonly audience: Words;
    readonly people: readonly PersonRow[];
    /** Who may be added (an editor's; the server's order). */
    readonly candidates: readonly { readonly id: string; readonly name: string }[];
    /** Whether Add a person shows: an editor, with someone left to add (the web's rule). */
    readonly canAdd: boolean;
}

/** The tab's parts from the people's answer; `me` is the app user id. */
export function settingsView(view: SpacePeopleView, me: string | null): SettingsView {
    const editor = view.access === 'editor';
    return {
        editor,
        audience: view.membersOnly
            ? settingsLine('audience-note', { context: 'private' })
            : settingsLine('audience-note'),
        people: view.people.map((person) => ({
            userId: person.userId,
            name: person.name,
            role: person.role,
            roleLabel: roleWords(person.role),
            self: person.userId === me,
            label: [person.name, roleWords(person.role)],
        })),
        candidates: editor ? view.candidates : [],
        canAdd: editor && view.candidates.length > 0,
    };
}

/** The people Add a person lists for `query`, matched as New room's picker matches (`fold`). */
export function candidateRows<T extends { readonly name: string }>(
    candidates: readonly T[],
    query: string,
): readonly T[] {
    const wanted = fold(query);
    return wanted === '' ? candidates : candidates.filter((candidate) => fold(candidate.name).includes(wanted));
}

/** Whether Rename shows: the people's (or the memory's) `access`, the web's `editor`. */
export const canRename = (view: Pick<SpacePeopleView, 'access'> | null): boolean => view?.access === 'editor';

/** A new name Save takes: not blank, within the limit, and not the name in force. */
export const renameAllowed = (text: string, current: string): boolean => {
    const next = text.trim();
    return next !== '' && next.length <= SPACE_NAME_MAX && next !== current;
};

/** A person's menu (an editor's): the two roles, the one held checked, then Remove. */
export function personMenu(row: PersonRow): readonly LineAction[] {
    return [
        ...SPACE_ROLES.map((role) => ({
            name: `role:${role}`,
            label: roleWords(role),
            checked: row.role === role,
        })),
        { name: 'remove', label: line('settings.remove'), destructive: true, icon: 'person.badge.minus' },
    ];
}

/** The role a menu action names, or null for Remove. */
export const menuRole = (name: string): SpaceRole | null =>
    name === 'role:editor' ? 'editor' : name === 'role:member' ? 'member' : null;

/**
 * Remove's question (a system alert, Cancel the default): what removing does, for them or for oneself.
 * Workspace admins stay editors of every Space without a row (shared's `spaceAccessLevel`): for
 * oneself the phone knows (`selfAdmin`, the shell's role) and says they keep it; for someone else it
 * doesn't, so the words name the exception.
 */
export function removeQuestion(row: Pick<PersonRow, 'name' | 'self'>, membersOnly: boolean, selfAdmin: boolean) {
    const context = row.self
        ? selfAdmin
            ? 'self-admin'
            : membersOnly
              ? 'self-private'
              : 'self'
        : membersOnly
          ? 'private'
          : undefined;
    return {
        title: removeLabel(row.name),
        message: line('settings.remove-question', {
            name: row.name,
            ...(context === undefined ? {} : { context }),
        }),
        confirm: line('settings.remove'),
    } as const;
}

/** What an action was, for its words. */
export type SpaceAdminAction =
    | { readonly kind: 'decide'; readonly decision: ProposalDecision }
    | { readonly kind: 'rename' }
    | { readonly kind: 'role' }
    | { readonly kind: 'remove' };

/** The refusals' words by code: the web's (`errors.spaces`, `errors.memory`), each with what it names. */
const CODE_WORDS: Readonly<Record<string, Words>> = {
    'spaces.not_found': error('spaces', 'not_found'),
    'spaces.editors_only': error('spaces', 'editors_only'),
    'spaces.person_not_in_workspace': error('spaces', 'person_not_in_workspace'),
    'spaces.person_not_in_space': error('spaces', 'person_not_in_space'),
    'spaces.role_choice': error('spaces', 'role_choice'),
    'spaces.name_invalid': error('spaces', 'name_invalid', { max: SPACE_NAME_MAX }),
    'memory.entry_not_found': error('memory', 'entry_not_found'),
    'memory.proposal_not_waiting': error('memory', 'proposal_not_waiting'),
    'memory.entry_changed': error('memory', 'entry_changed'),
    'memory.duplicate_entry': error('memory', 'duplicate_entry'),
    'memory.entries_full': error('memory', 'entries_full', { max: SPACE_MEMORY_ENTRIES_MAX }),
};

/** A refusal with no code this build words, by its status. */
const STATUS_WORDS: Readonly<Record<number, Words>> = {
    401: line('new.sign-in'),
    403: error('spaces', 'editors_only'),
    404: error('spaces', 'not_found'),
    429: line('new.too-many'),
};

const failed = (action: SpaceAdminAction): Words =>
    action.kind === 'decide'
        ? memory('save-failed')
        : action.kind === 'rename'
          ? settingsLine('name.failed')
          : settingsLine('people.save-failed');

/** The words of a refusal, by its code, else its status, else the action's own "Could not …". */
export function refusalWords(action: SpaceAdminAction, code: string | null, status: number): Words {
    if (code !== null && Object.hasOwn(CODE_WORDS, code)) {
        return CODE_WORDS[code]!;
    }
    // A 400 to a rename with no code we know is the name the web refuses.
    if (action.kind === 'rename' && status === 400) {
        return CODE_WORDS['spaces.name_invalid']!;
    }
    return STATUS_WORDS[status] ?? failed(action);
}

/** What an action came to, in words: the web's toast, "Needs a connection", or null when it says nothing. */
export function spaceAdminNotice(action: SpaceAdminAction, result: SpaceAdminResult): Words | null {
    switch (result.outcome) {
        case 'offline':
            return NEEDS_CONNECTION;
        case 'no-answer':
            return line('settings.no-answer');
        case 'refused':
            return refusalWords(action, result.code, result.status);
        case 'left':
            return null;
        case 'done':
            return action.kind === 'rename'
                ? RENAMED
                : action.kind === 'decide'
                  ? line(action.decision === 'approve' ? 'settings.approved' : 'settings.rejected')
                  : null;
    }
}
