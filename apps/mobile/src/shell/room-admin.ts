import { personLabels } from '@socio/shared/rooms/room-speakers';
import type { RoomMemberView, RoomPerson, RoomRole, RoomSocioView, RoomView } from '@socio/shared/rooms/rooms';

import { ACTIONS, type LineAction } from '../chat/long-press';
import { roomDialogs, roomMembers, rooms, type Words } from '../i18n/words';
import type { LeavePlan, RoomActionOutcome } from '../sync/room-actions';

import { BLOCK_COPY, NO_ANSWER, REFUSAL_COPY, ROOM_GONE } from './room-invites';
import { candidateRows } from './space-settings';

// A room's administration on the phone, the web's Members panel
// (packages/client/src/modules/rooms/MembersPanel.tsx) and Leave dialog
// (RoomDialogs.tsx's LeaveRoom), by the same rules:
// - **Who sees what.** A room admin of a live room (Rooms on, not archived:
//   the web's `manage`) invites people and removes a member or takes back an
//   invite, never themselves (they leave instead); they remove a socio that
//   doesn't lead, one asked for too (the web's Remove, which declines the
//   request). A workspace admin in a live room lets in a socio someone asked
//   for (the web's Let in; the server's `requireAdmin`). Everyone leaves.
// - **Leaving** asks first, in the web's words: plainly; the only admin with
//   others in the room picks who takes the role on (they leave once it's
//   theirs); the only person in the room archives it instead.
// - **Outcomes** are the web's toasts where they have one (`rooms.members`,
//   `rooms.dialogs`), refusals by code or status (never the server's text):
//   a role that changed meanwhile says so, and the view is read again so the
//   buttons follow.
// No React Native: tests/shell runs it under Node.

/** What the person looking may do in the room now. */
export interface RoomAbilities {
    /** A room admin of a live room: invite, remove people, remove socios that don't lead. */
    readonly manage: boolean;
    /** A workspace admin in a live room: let in a socio someone asked for. */
    readonly letIn: boolean;
}

/** The web's `manage` and Let in, from the room's view and whether the person is a workspace admin (shared's `isAdmin`). */
export function roomAbilities(
    view: Pick<RoomView, 'roomsEnabled' | 'archivedAt' | 'role'> | null,
    workspaceAdmin: boolean,
): RoomAbilities {
    const live = view !== null && view.roomsEnabled && !view.archivedAt;
    return {
        manage: live && view.role === 'admin',
        letIn: live && workspaceAdmin,
    };
}

/** A person's row menu: Remove from room, or Take back invite; none for oneself or a non-admin. */
export function memberActions(
    member: Pick<RoomMemberView, 'userId' | 'status'>,
    abilities: RoomAbilities,
    me: string,
): LineAction[] {
    if (!abilities.manage || member.userId === me) {
        return [];
    }
    return [
        member.status === 'invited'
            ? { name: 'take-back', label: roomMembers('member.take-back'), destructive: true, icon: 'xmark.circle' }
            : { name: 'remove', label: roomMembers('member.remove'), destructive: true, icon: 'person.badge.minus' },
    ];
}

/** "Options for Ana", the person's menu button. */
export const memberOptionsLabel = (name: string): Words => roomMembers('member.options', { name });

/** A socio's buttons: Let in for a workspace admin (one asked for), Remove for a room admin (not the lead). */
export function socioActions(
    socio: Pick<RoomSocioView, 'status' | 'lead'>,
    abilities: RoomAbilities,
): { readonly letIn: boolean; readonly remove: boolean } {
    return {
        letIn: abilities.letIn && socio.status === 'requested',
        remove: abilities.manage && !socio.lead && (socio.status === 'active' || socio.status === 'requested'),
    };
}

export const LET_IN = roomMembers('socio.let-in');
export const letInLabel = (name: string): Words => rooms('members.let-in-label', { name });
export const SOCIO_REMOVE = roomMembers('socio.remove');
export const socioRemoveLabel = (name: string): Words => roomMembers('socio.remove-label', { name });

/** The Invite someone row, and the invite sheet's title. */
export const INVITE_SOMEONE = roomMembers('invite-someone');
export const INVITE_NOTE = roomMembers('invite.note');
export const INVITE_LOADING = roomMembers('invite.loading');
export const INVITE_EVERYONE = roomMembers('invite.everyone');
/** Try again, under a read of whom to invite that failed (the room menu's words). */
export const INVITE_RETRY = rooms('menu.try-again');
export const INVITE_PERSON = roomMembers('invite.person');
export const INVITE_ROLE = roomMembers('invite.role');
export const INVITE_ROLES: readonly RoomRole[] = ['member', 'admin'];
export const roleWords = (role: RoomRole): Words => roomMembers(`member.role.${role}`);
/** What a screen reader adds to a person in the invite sheet: "Invites them as Member". */
export const inviteHint = (role: RoomRole): Words => rooms('members.invite-hint', { role: roleWords(role) });

/** The people the invite sheet lists for `query`, by name (New room's match). */
export const invitableRows = (people: readonly RoomPerson[], query: string): readonly RoomPerson[] =>
    candidateRows(people, query);

export const LEAVE_ROOM = roomMembers('leave');

/** How leaving goes for the person: plainly, by handing the admin role on, or by archiving the room. */
export type LeaveKind = 'leave' | 'handover' | 'stuck';

/** Leave's question, the web's LeaveRoom dialog. */
export interface LeaveQuestion {
    readonly kind: LeaveKind;
    readonly title: Words;
    readonly message: Words;
    readonly confirm: Words;
    readonly keep: Words;
    /** Who could take the admin role on (`handover`): the other active members, numbered when two share a name. */
    readonly successors: readonly { readonly userId: string; readonly name: string }[];
    /** The successor's picker's label. */
    readonly pick: Words;
}

/**
 * Leave's question for the person (`me`), from the room's view as the phone holds it (the web's
 * `soleAdmin` and `successorsOf`); a view the phone doesn't hold leaves plainly, and the server's
 * `last_admin` says so if it must.
 */
export function leaveQuestion(view: Pick<RoomView, 'members'> | null, me: string, title: string): LeaveQuestion {
    const members = view?.members ?? [];
    const admins = members.filter((member) => member.status === 'active' && member.role === 'admin');
    const sole = admins.length === 1 && admins[0]!.userId === me;
    const labels = personLabels(members);
    const successors = sole
        ? members
              .filter((member) => member.status === 'active' && member.userId !== me)
              .map((member) => ({ userId: member.userId, name: labels.get(member.userId) ?? member.name }))
        : [];
    const kind: LeaveKind = !sole ? 'leave' : successors.length === 0 ? 'stuck' : 'handover';
    const context: Readonly<Record<string, string>> = kind === 'leave' ? {} : { context: kind };
    return {
        kind,
        title: roomDialogs('leave.title', { title }),
        message: roomDialogs('leave.description', context),
        confirm: roomDialogs('leave.action', context),
        keep: ACTIONS.cancel,
        successors,
        pick: roomDialogs('leave.new-admin'),
    };
}

/** What the server is asked, for a question and the successor picked (the first by default, as the web's). */
export function leavePlan(question: Pick<LeaveQuestion, 'kind' | 'successors'>, successor: string | null): LeavePlan {
    switch (question.kind) {
        case 'leave':
            return { kind: 'leave' };
        case 'stuck':
            return { kind: 'archive' };
        case 'handover': {
            const picked = question.successors.find((person) => person.userId === successor) ?? question.successors[0];
            return picked === undefined ? { kind: 'leave' } : { kind: 'handover', successor: picked.userId };
        }
    }
}

/** An admin's action, for its words. */
export type RoomAdminAction =
    | { readonly kind: 'invite'; readonly name: string }
    | { readonly kind: 'remove'; readonly name: string; readonly invited: boolean }
    | { readonly kind: 'let-in'; readonly name: string }
    | { readonly kind: 'remove-socio'; readonly name: string }
    | { readonly kind: 'leave'; readonly title: string; readonly plan: LeavePlan['kind'] }
    | { readonly kind: 'invitable' };

/** Refusals of an admin's action, by code: the web's rules in the app's words. */
const ADMIN_REFUSALS: Readonly<Record<string, Words>> = {
    not_admin: rooms('outcomes.refused.not-admin'),
    'access.admin_only': rooms('outcomes.refused.workspace-admin'),
    'http-403': rooms('outcomes.refused.not-admin'),
    last_admin: rooms('outcomes.refused.last-admin'),
    not_eligible: rooms('outcomes.refused.not-eligible'),
    conflict: rooms('outcomes.refused.conflict'),
};

/** What it said when the server took it: the web's toast. */
function doneWords(action: RoomAdminAction): Words | null {
    switch (action.kind) {
        case 'invite':
            return roomMembers('invite.invited', { name: action.name });
        case 'remove':
            return action.invited
                ? roomMembers('member.taken-back', { name: action.name })
                : roomMembers('member.removed', { name: action.name });
        case 'let-in':
            return roomMembers('socio.let-in-done', { name: action.name });
        case 'remove-socio':
            return roomMembers('socio.removed', { name: action.name });
        case 'leave':
            return action.plan === 'archive'
                ? roomDialogs('leave.archived', { title: action.title })
                : roomDialogs('leave.left', { title: action.title });
        case 'invitable':
            return null;
    }
}

/** When no code says why: the web's fallback for the action. */
function fallbackWords(action: RoomAdminAction): Words {
    switch (action.kind) {
        case 'invite':
            return roomMembers('invite.failed');
        case 'remove':
            return roomMembers('member.remove-failed');
        case 'let-in':
            return roomMembers('socio.let-in-failed');
        case 'remove-socio':
            return roomMembers('socio.remove-failed');
        case 'leave':
            return roomDialogs('leave.failed');
        case 'invitable':
            return roomMembers('invite.list-failed');
    }
}

/**
 * What an admin's action came to, in words; null while another request for the room goes. A 404
 * on a change to someone (they left, or the invite went, meanwhile) says the room changed; the view
 * read again says whether the reader is still in it.
 */
export function roomAdminNotice(action: RoomAdminAction, outcome: RoomActionOutcome<unknown>): Words | null {
    switch (outcome.kind) {
        case 'done':
            return doneWords(action);
        case 'busy':
            return null;
        case 'blocked':
            return BLOCK_COPY[outcome.reason];
        case 'gone':
            return action.kind === 'leave' || action.kind === 'invitable'
                ? ROOM_GONE
                : rooms('outcomes.refused.conflict');
        case 'no-answer':
            return NO_ANSWER;
        case 'refused':
            return ADMIN_REFUSALS[outcome.reason] ?? REFUSAL_COPY[outcome.reason] ?? fallbackWords(action);
    }
}
