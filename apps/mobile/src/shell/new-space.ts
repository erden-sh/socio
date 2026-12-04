import { isAdmin } from '@socio/shared/roles';
import { SPACE_DESCRIPTION_MAX, SPACE_NAME_MAX } from '@socio/shared/spaces/create-input';

import { spaces as line, type Words } from '../i18n/words';
import type { ShellWorkspace } from '../sync/shell';
import type { SpaceCreateBlock, SpaceCreateOutcome } from '../sync/space-create';

// New Space (CB-410): the web's create dialog (packages/client's
// WorkspaceDialog, `{ type: 'space' }`, and SpaceSettings' SpaceAudienceField)
// on a phone, the `NewSpace` modal from the Spaces list's header. The same
// fields (Name, "What belongs here?", "Who can see it"), the same rule for who
// sees the action (the server's `permissions.createSpaces`, never a role check
// of our own) and the same request (src/sync/space-create.ts). Its words are
// keys of `app.spaces` (words.ts), the web's. No React Native, so tests/shell
// runs it under Node.

export const NEW_SPACE_LABEL = line('new.label');
/** The web dialog's title for a Space. */
export const NEW_SPACE_TITLE = line('new.title');
export const NAME_LABEL = line('new.name');
export const DESCRIPTION_LABEL = line('new.description');
export const AUDIENCE_LEGEND = line('new.audience');
export const CREATE_ACTION = line('new.create');
export const CANCEL_ACTION = line('new.cancel');
export { SPACE_DESCRIPTION_MAX, SPACE_NAME_MAX };

/**
 * Whether the person may create Spaces: the server's word in `GET /api/workspace`
 * (`permissions.createSpaces`), as the web's sidebar reads it. Missing (an older
 * server, or before the first answer): no.
 */
export const canCreateSpace = (workspace: Pick<ShellWorkspace, 'permissions'> | null): boolean =>
    workspace?.permissions?.createSpaces === true;

/** One of the two audiences, as the web's radio cards. */
export interface AudienceChoice {
    /** Private: only its people. */
    readonly private: boolean;
    readonly title: Words;
    /** What it covers; the private one's names what a private Space covers, the web's `PRIVATE_SPACE_COVERS`. */
    readonly detail: Words;
    /** Only admins make a Space for the whole workspace. */
    readonly disabled: boolean;
    readonly testID: string;
}

/** The web's two choices, worded as it words them for an admin or anyone else. */
export function audienceChoices(admin: boolean): readonly AudienceChoice[] {
    return [
        {
            private: false,
            title: line('new.workspace'),
            detail: admin ? line('new.workspace-detail') : line('new.workspace-detail', { context: 'member' }),
            disabled: !admin,
            testID: 'new-space-audience-workspace',
        },
        {
            private: true,
            title: line('new.private'),
            detail: line('new.private-detail'),
            disabled: false,
            testID: 'new-space-audience-private',
        },
    ];
}

/** The form as it opens: an admin's Space is for the whole workspace unless they keep it private; anyone else's is private. */
export function newSpaceStart(workspace: Pick<ShellWorkspace, 'user'> | null): { admin: boolean; private: boolean } {
    const admin = workspace !== null && isAdmin(workspace.user);
    return { admin, private: !admin };
}

/** Whether Create can go: a name, nothing in flight, and a connection. */
export const canSubmitSpace = (name: string, busy: boolean, blocked: SpaceCreateBlock | null): boolean =>
    name.trim() !== '' && !busy && blocked === null;

/** Offline: the workspace makes a Space (its id, who may), so it can't wait in the outbox. */
export const SPACE_NEEDS_CONNECTION = line('new.needs-connection');

const SIGN_IN_AGAIN = line('new.sign-in');

/** Why nothing can go now, in the screens' words (room-invites' `BLOCK_COPY`). */
export const SPACE_BLOCK_COPY: Readonly<Record<SpaceCreateBlock, Words>> = {
    offline: SPACE_NEEDS_CONNECTION,
    away: SPACE_NEEDS_CONNECTION,
    'sign-in': SIGN_IN_AGAIN,
    update: line('new.update'),
};

export const SPACE_NO_ANSWER = line('new.no-answer');
export const SPACE_CREATE_FAILED = line('new.failed');

/**
 * A refusal's words, by status (the server sends no `code` here), never its text: a 400's and a
 * 403's are shared's `SPACE_NAME_ERROR` and `SPACE_CREATE_REFUSED`, the web's, as keys.
 */
const REFUSAL_COPY: Readonly<Record<string, Words>> = {
    'http-400': line('new.invalid', { max: SPACE_NAME_MAX }),
    'http-403': line('new.refused'),
    'http-401': SIGN_IN_AGAIN,
    'http-429': line('new.too-many'),
};

/** What an outcome says on the form, or null when it worked (or another create is going). */
export function spaceCreateCopy(outcome: SpaceCreateOutcome): Words | null {
    switch (outcome.kind) {
        case 'done':
        case 'busy':
            return null;
        case 'blocked':
            return SPACE_BLOCK_COPY[outcome.reason];
        case 'no-answer':
            return SPACE_NO_ANSWER;
        case 'refused':
            return REFUSAL_COPY[outcome.reason] ?? SPACE_CREATE_FAILED;
    }
}

/**
 * Leaving New Space with something typed (Cancel, a swipe down on its page
 * sheet, Back) asks first (CB-421): Discard closes it, Cancel stays.
 */
export const DISCARD_SPACE_QUESTION = line('new.discard-question');
export const DISCARD_SPACE = { name: 'discard', label: line('new.discard'), destructive: true } as const;

/** Whether leaving asks: a name or a description typed. */
export const newSpaceAsks = (name: string, description: string) => name.trim() !== '' || description.trim() !== '';
