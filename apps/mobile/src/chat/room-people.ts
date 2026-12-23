import { characterFor, characterOf, type LocalId } from '@socio/shared/mascot';
import { initials, personLabels, personTones, toneIndex } from '@socio/shared/rooms/room-speakers';
import { answeringSocios } from '@socio/shared/rooms/room-view';
import type { RoomMemberView, RoomSocioView, RoomView } from '@socio/shared/rooms/rooms';
import type { Dot } from '@socio/shared/types';

import { type Line, roomMembers, rooms, webRooms, type Words } from '../i18n/words';
import type { ToneName } from '../theme/theme';

// Who is in a room, as its screen shows them: the
// people's avatars (initials on a squircle in a tone), the header's lines and
// the read-only Members sheet. The rules are shared's (room-speakers.ts,
// room-view.ts); the tones are the app's own, from theme.json's module tones,
// the same six hues as the web's class table (RoomSpeaker.tsx). Never by color
// alone: a name is always beside an avatar. Every word of the app's own is a
// key of `app.rooms`, who is here the web's `rooms` key (shared's
// `presenceLine`), and the status line's parts follow shared's `roomStatus`
// (the web's, in English) word for word in en-US. No React Native here: tests/chat runs it under Node.

/** People's avatar tones, indexed by shared's `toneIndex`/`personTones`. */
export const PERSON_TONES: readonly ToneName[] = ['sky', 'amber', 'violet', 'emerald', 'rose', 'slate'];

/** A person's avatar: their initials in their tone. */
export interface PersonMark {
    readonly initials: string;
    readonly tone: ToneName;
}

/** How the room tells its people apart: each one's tone and, for same-named members, a numbered name. */
export interface RoomPeople {
    /** A person's avatar by id, their name's tone when the room doesn't know them. */
    mark(id: string | undefined, name: string): PersonMark;
    /** The name the room shows: "Ana Lima · 2" for same-named members, else their current name, else `stamped`. */
    name(id: string | undefined, stamped: string): string;
}

/** Each person's tone and shown name in a room, from its view and the authors its messages carry. */
export function roomPeople(
    view: Pick<RoomView, 'members'> | null,
    authors: Iterable<{ id?: string; name: string }> = [],
): RoomPeople {
    const members = view?.members ?? [];
    const tones = personTones(
        [...members.map((member) => ({ id: member.userId, name: member.name })), ...authors],
        PERSON_TONES.length,
    );
    const labels = personLabels(members);
    const current = new Map(members.map((member) => [member.userId, member.name]));
    return {
        mark(id, name) {
            const index = (id === undefined ? undefined : tones.get(id)) ?? toneIndex(name, PERSON_TONES.length);
            return { initials: initials(name), tone: PERSON_TONES[index]! };
        },
        name(id, stamped) {
            if (id === undefined) {
                return stamped;
            }
            return labels.get(id) ?? current.get(id) ?? stamped;
        },
    };
}

/** "Ben is here", "Ana and Bo are here", "Ana, Bo and 2 others are here" (a list through Intl); null with nobody. */
export function presenceSaid(names: readonly string[]): Words | null {
    if (names.length === 0) {
        return null;
    }
    if (names.length <= 2) {
        return webRooms('presence.here', { names, count: names.length });
    }
    return webRooms('presence.more', { first: names[0]!, second: names[1]!, count: names.length - 2 });
}

/** Why nobody can write in the room now (shared's `readOnlyReason`, the web's English), by its kind. */
export type ReadOnlyKind = 'rooms-off' | 'archived' | 'no-lead';

/**
 * Why nobody can write in the room now, or null when they can, by shared's `readOnlyReason` rules
 * (src/sync/rooms.ts `roomReadOnly`): Rooms off (the shell's switch or the view's), the room archived
 * (the chat row's, else the view's), or no active lead socio.
 */
export function roomReadOnlyKind(
    room: { readonly archivedAt?: number | null | undefined },
    view: Pick<RoomView, 'roomsEnabled' | 'socios' | 'archivedAt'> | null | undefined,
    roomsEnabled: boolean,
): ReadOnlyKind | null {
    if (!roomsEnabled || view?.roomsEnabled === false) {
        return 'rooms-off';
    }
    if (room.archivedAt ?? view?.archivedAt) {
        return 'archived';
    }
    if (view && !view.socios.some((socio) => socio.lead && socio.status === 'active')) {
        return 'no-lead';
    }
    return null;
}

/** The read-only line in place of the composer, or null when the room takes messages. */
export const roomReadOnlyLine = (...args: Parameters<typeof roomReadOnlyKind>): Words | null => {
    const kind = roomReadOnlyKind(...args);
    return kind === null ? null : rooms(`read-only.${kind}`);
};

/**
 * The status line's parts (shared's `roomStatus`, which the web says in English): "Room", how many
 * people, the socios that answer, "you’re an admin", "all socios paused". The screen joins them with " · ".
 */
export function roomStatusParts(
    room: Pick<RoomView, 'members' | 'role'> | null,
    socios: readonly Pick<RoomSocioView, 'name'>[],
    paused: boolean,
): Words[] {
    if (room === null) {
        return [webRooms('status')];
    }
    const people = room.members.filter((member) => member.status === 'active').length;
    return [
        webRooms('status'),
        rooms('header.people', { count: people }),
        ...(socios.length === 0
            ? []
            : [rooms('header.answers', { names: socios.map((socio) => socio.name), count: socios.length })]),
        ...(room.role === 'admin' ? [rooms('header.admin')] : []),
        ...(paused ? [rooms('header.paused')] : []),
    ];
}

/** A socio's mark in the header's stack. */
export interface SocioMark {
    readonly dotId: string;
    readonly name: string;
    readonly character: LocalId;
}

/** The room's header: its title, its status line, its socios' stack and who else is looking. */
export interface RoomHeaderView {
    readonly title: string;
    /** The status line's parts: "Room · 3 people · Sebas answers · you’re an admin" (`roomStatusParts`). */
    readonly status: readonly Words[];
    /** The answering socios, the lead first, at most `SOCIOS_SHOWN`. */
    readonly socios: readonly SocioMark[];
    /** How many more socios answer than the stack shows. */
    readonly moreSocios: number;
    /** The others looking at the room, with their avatars (hidden from screen readers). */
    readonly here: readonly (PersonMark & { readonly userId: string })[];
    /** "Ben is here", or null. */
    readonly presence: Words | null;
}

/** The status line as said: its parts joined with " · ". */
export const statusSaid = (header: Pick<RoomHeaderView, 'status'>, say: (line: Words) => string): string =>
    header.status.map(say).join(' · ');

/** What a screen reader hears for the whole header, once, as it reaches it (never announced): its lines as sentences. */
export const headerLabel = (header: RoomHeaderView, say: (line: Words) => string): string =>
    [header.title, statusSaid(header, say), header.presence === null ? '' : say(header.presence)]
        .filter((part) => part !== '')
        .join('. ');

/** Socios the header's stack shows (the web's SOCIO_STACK_SHOWN). */
export const SOCIOS_SHOWN = 3;

const socioMark = (dotId: string, name: string, dots: readonly Dot[]): SocioMark => {
    const dot = dots.find((known) => known.id === dotId);
    return { dotId, name, character: dot === undefined ? characterFor(dotId) : characterOf(dot) };
};

export interface RoomHeaderInput {
    readonly title: string;
    readonly view: RoomView | null;
    readonly dots: readonly Dot[];
    /** Settings → Socios paused (`settings.paused`). */
    readonly paused: boolean;
    /** Who else is looking (`rooms.presence(id)`), never the reader. */
    readonly present: readonly { readonly userId: string; readonly name: string }[];
    readonly me: string;
}

export function roomHeader(input: RoomHeaderInput): RoomHeaderView {
    const { view, dots } = input;
    const answering = answeringSocios(view?.socios ?? []);
    const people = roomPeople(view);
    const here = input.present.filter((person) => person.userId !== input.me);
    const names = here.map((person) => people.name(person.userId, person.name));
    return {
        title: input.title,
        status: roomStatusParts(view, answering, input.paused),
        socios: answering.slice(0, SOCIOS_SHOWN).map((socio) => socioMark(socio.dotId, socio.name, dots)),
        moreSocios: Math.max(0, answering.length - SOCIOS_SHOWN),
        here: here.map((person, at) => ({ userId: person.userId, ...people.mark(person.userId, names[at]!) })),
        presence: presenceSaid(names),
    };
}

/** One row of the Members sheet. */
export interface MemberRow {
    readonly id: string;
    /** The name; the reader's own as "Ana (you)". */
    readonly name: Line;
    /** "Admin", "Invited", "Lead", "Asked for", or null. */
    readonly detail: Words | null;
    readonly you: boolean;
    readonly person: PersonMark | null;
    readonly socio: SocioMark | null;
}

/** The Members sheet: the room's people, then its socios, and the web link for what the phone doesn't manage. */
export interface MembersView {
    readonly people: readonly MemberRow[];
    readonly socios: readonly MemberRow[];
    /** Through `useOpenLink`, with its sign-in line: the room on the web, for roles, the lead and limits. */
    readonly manage: { readonly label: Words; readonly href: string };
}

export const MANAGE_ON_WEB = rooms('members.manage');
export const MEMBERS_TITLE = webRooms('members');
/** What the room's title says it does, and its ⋯ button's label. */
export const MEMBERS_HINT = rooms('header.members-hint');
export const ROOM_MENU = rooms('header.menu');
export const MEMBERS_OFFLINE = rooms('members.offline');
export const PEOPLE_TITLE = rooms('members.people');
export const SOCIOS_TITLE = rooms('members.socios');

const memberDetail = (member: Pick<RoomMemberView, 'role' | 'status'>): Words | null =>
    member.status === 'invited'
        ? roomMembers('member.invited')
        : member.role === 'admin'
          ? roomMembers('member.role.admin')
          : null;

/** What a screen reader says for a member's row: "Ana, Admin". */
export const memberLabel = (row: Pick<MemberRow, 'name' | 'detail'>): Words | Line =>
    row.detail === null ? row.name : rooms('members.row', { name: row.name, detail: row.detail });

/** The Members sheet's rows: active people first (the reader as "You"), then those invited; the socios, lead first. */
export function membersView(roomId: string, view: RoomView, dots: readonly Dot[], me: string): MembersView {
    const people = roomPeople(view);
    const order = (member: RoomMemberView) => (member.status === 'active' ? 0 : 1);
    const members = [...view.members].sort((a, b) => order(a) - order(b));
    const socios = view.socios
        .filter((socio) => socio.status === 'active' || socio.status === 'requested')
        .sort((a, b) => Number(b.lead) - Number(a.lead));
    return {
        people: members.map((member) => {
            const you = member.userId === me;
            const name = people.name(member.userId, member.name);
            return {
                id: member.userId,
                name: you ? rooms('members.you', { name }) : name,
                detail: memberDetail(member),
                you,
                person: people.mark(member.userId, name),
                socio: null,
            };
        }),
        socios: socios.map((socio) => ({
            id: socio.dotId,
            name: socio.name,
            detail:
                socio.status === 'requested'
                    ? rooms('members.asked-for')
                    : socio.lead
                      ? roomMembers('socio.lead')
                      : null,
            you: false,
            person: null,
            socio: socioMark(socio.dotId, socio.name, dots),
        })),
        manage: { label: MANAGE_ON_WEB, href: `/chats/${encodeURIComponent(roomId)}` },
    };
}
