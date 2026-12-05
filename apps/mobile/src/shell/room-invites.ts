import { ROOM_NOTIFY_CHOICES, type RoomNotifyLevel } from '@socio/shared/rooms/room-notices';
import type { RoomInvite } from '@socio/shared/rooms/rooms';
import type { State } from '@socio/shared/types';

import { inbox, roomDialogs, rooms, webRooms, type Words } from '../i18n/words';
import type { RoomActionBlock, RoomActionOutcome, RoomActions } from '../sync/room-actions';

import { roomsOn } from './chat-list';
import { type InviteRow, SECTION_TITLES } from './inbox';

// Room invites and the room's menu, the web's InvitesDialog and room menu on
// a phone. No React Native, so tests/shell runs it under Node.
// - The invites show only while the workspace has rooms on (the web's
//   `useRoomInvites(roomsOn(state))`), newest first: in the Inbox and above
//   Home's Rooms. A row opens the invite's sheet, which shows the disclosure
//   before Join (accepting posts its version) and Decline.
// - The room's menu: the reader's notification level (shared's
//   `ROOM_NOTIFY_CHOICES`), Members and "Open in your browser".
// - "New room" (Home's Rooms) opens the app's own New room (CB-470, the owner's
//   reversal of the earlier plan for making a room: src/shell/new-room.ts).
// Every outcome is worded here by its kind and code, never the server's text.
// The invite rows (the Inbox's and Home's) and the sheet's line say `app.inbox`
// keys; the sheet's buttons and outcomes and the room's menu `app.rooms` keys
// (the notification choices shared's ROOM_NOTIFY_CHOICES word for word in en-US).

/** The invites' heading, in the Inbox and over Home's Rooms. */
export const INVITES_TITLE = SECTION_TITLES.invites;
/** What a screen reader adds to an invite's row: tapping it shows the invite's sheet. */
export const SHOWS_INVITE = inbox('invites.opens');
export const JOIN = rooms('invite.join');
export const DECLINE = roomDialogs('invites.decline');
/** Home's New room row, and the New room sheet's title. */
export const NEW_ROOM = roomDialogs('create.title');
export const NEW_ROOM_HINT = rooms('new.hint');
export const JOIN_HINT = rooms('invite.join-hint');
/** Said once Join or Decline went through. */
export const joinedLine = (title: string): Words => rooms('invite.joined', { title });
export const declinedLine = (title: string): Words => rooms('invite.declined', { title });
/** A room's page on the web, for "Open in your browser" (through useOpenLink). */
export const roomWebHref = (roomId: string) => `/chats/${encodeURIComponent(roomId)}`;
export const NOTIFICATIONS_TITLE = rooms('menu.notifications');
export const MEMBERS = webRooms('members');
export const NOTIFY_OFFLINE = rooms('menu.notify-offline');

/** The invites the person sees, newest first, as Inbox and Home rows; none while rooms are off. */
export function inviteRows(
    invites: readonly RoomInvite[],
    state: Pick<State, 'settings'> | null | undefined,
): InviteRow[] {
    if (!roomsOn(state)) {
        return [];
    }
    return [...invites]
        .sort((a, b) => b.invitedAt - a.invitedAt || a.title.localeCompare(b.title))
        .map((invite) => {
            const subtitle = invitedLine(invite);
            return {
                id: invite.roomId,
                title: invite.title,
                subtitle,
                accessibilityLabel: inbox('invites.label', { title: invite.title, line: subtitle }),
            };
        });
}

/**
 * "Ana invited you as an admin · 3 people in it", the web's line without its date: who asked (or
 * "You were invited"), the `admin` context for an admin's invite, and the people as a plural.
 */
export function invitedLine(invite: Pick<RoomInvite, 'invitedByName' | 'role' | 'memberCount'>): Words {
    const name = invite.invitedByName?.trim() ?? '';
    const values = {
        count: invite.memberCount,
        ...(invite.role === 'admin' ? { context: 'admin' } : {}),
    };
    return name === '' ? inbox('invites.line-anonymous', values) : inbox('invites.line', { name, ...values });
}

export interface InviteDetail {
    readonly title: string;
    /** Who asked, the role, how many are in it and, when it runs out, until when (a date through Intl). */
    readonly line: Words;
    /** What joining shares: the server's disclosure, shown before Join. */
    readonly disclosure: string;
    readonly disclosureVersion: number;
}

/** An invite's sheet. */
export function inviteDetail(invite: RoomInvite): InviteDetail {
    const line = invitedLine(invite);
    return {
        title: invite.title,
        line: invite.inviteExpiresAt === null ? line : inbox('invites.until', { line, date: invite.inviteExpiresAt }),
        disclosure: invite.disclosure.text,
        disclosureVersion: invite.disclosure.version,
    };
}

/** Why a request can't go now, in the screens' words. */
export const BLOCK_COPY: Readonly<Record<RoomActionBlock, Words>> = {
    offline: rooms('outcomes.blocked.offline'),
    away: rooms('outcomes.blocked.offline'),
    'sign-in': rooms('outcomes.blocked.sign-in'),
    update: rooms('outcomes.blocked.update'),
};

/** The refusals' words, by code (shared's `RoomRefusal`) or status. */
export const REFUSAL_COPY: Readonly<Record<string, Words>> = {
    expired: rooms('outcomes.refused.expired'),
    rooms_off: rooms('outcomes.refused.rooms-off'),
    archived: rooms('outcomes.refused.archived'),
    disclosure: rooms('outcomes.refused.disclosure'),
    'http-401': rooms('outcomes.blocked.sign-in'),
    'http-429': rooms('outcomes.refused.too-many'),
};
export const ACTION_FALLBACK = rooms('outcomes.fallback');
export const INVITE_GONE = rooms('outcomes.invite-gone');
export const ROOM_GONE = rooms('outcomes.room-gone');
export const NO_ANSWER = rooms('outcomes.no-answer');

/** What an outcome says on screen, or null when it worked (or another request is going). */
export function roomActionCopy(outcome: RoomActionOutcome<unknown>, about: 'invite' | 'room'): Words | null {
    switch (outcome.kind) {
        case 'done':
        case 'busy':
            return null;
        case 'blocked':
            return BLOCK_COPY[outcome.reason];
        case 'gone':
            return about === 'invite' ? INVITE_GONE : ROOM_GONE;
        case 'no-answer':
            return NO_ANSWER;
        case 'refused':
            return REFUSAL_COPY[outcome.reason] ?? ACTION_FALLBACK;
    }
}

export const NOTIFY_RETRY = rooms('menu.try-again');

/**
 * When the room menu reads the reader's level again after a read: once the
 * room's other request ends (`when-free`: this one wasn't sent), on Try again
 * (`button`: no answer, gone or refused), or never (read; or offline, which
 * reads again as the connection comes back).
 */
export function notifyReadRetry(outcome: RoomActionOutcome<unknown>): 'when-free' | 'button' | null {
    switch (outcome.kind) {
        case 'done':
        case 'blocked':
            return null;
        case 'busy':
            return 'when-free';
        case 'gone':
        case 'no-answer':
        case 'refused':
            return 'button';
    }
}

/**
 * Calls `then` once, as soon as room `id` has no request going: at once when
 * the other request ended before the subscription was in place, else on the
 * change that frees it. Returns the stop, which the caller runs on unmount.
 */
export function whenRoomFree(
    actions: Pick<RoomActions, 'busy' | 'subscribe'>,
    id: string,
    then: () => void,
): () => void {
    let done = false;
    let off = () => {};
    const check = () => {
        if (!done && !actions.busy(id)) {
            done = true;
            off();
            then();
        }
    };
    off = actions.subscribe(check);
    // The other request may have ended between the refusal and the subscription.
    if (done) {
        off();
    }
    check();
    return () => {
        done = true;
        off();
    };
}

export interface NotifyChoice {
    readonly level: RoomNotifyLevel;
    readonly label: Words;
    readonly note: Words;
    readonly selected: boolean;
    /** "Everything. Every reply in the room, …". */
    readonly accessibilityLabel: Words;
}

/** Each level's key, the words shared's ROOM_NOTIFY_CHOICES give it in English. */
const NOTIFY_KEYS: Readonly<Record<RoomNotifyLevel, string>> = { all: 'all', mentions: 'mentions', mute: 'mute' };

/** The room menu's notification choices, the reader's marked; none marked until it has been read. */
export function notifyChoices(level: RoomNotifyLevel | null): NotifyChoice[] {
    return ROOM_NOTIFY_CHOICES.map((choice) => ({
        level: choice.level,
        label: rooms(`menu.levels.${NOTIFY_KEYS[choice.level]}`),
        note: rooms(`menu.levels.${NOTIFY_KEYS[choice.level]}-note`),
        selected: choice.level === level,
        accessibilityLabel: rooms('menu.choice', {
            label: rooms(`menu.levels.${NOTIFY_KEYS[choice.level]}`),
            note: rooms(`menu.levels.${NOTIFY_KEYS[choice.level]}-note`),
        }),
    }));
}
