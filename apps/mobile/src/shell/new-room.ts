import { characterOf, type LocalId } from '@socio/shared/mascot';
import { initials, toneIndex } from '@socio/shared/rooms/room-speakers';
import { roomEligibleSocio, type RoomPerson } from '@socio/shared/rooms/rooms';
import { type Dot, MAX_CHAT_TITLE, type State } from '@socio/shared/types';

import { ACTIONS, type LineAction } from '../chat/long-press';
import { type PersonMark, PERSON_TONES } from '../chat/room-people';
import { chat, type Line, roomDialogs, rooms, webRooms, type Words } from '../i18n/words';
import type { RoomCreateBlock, RoomCreateOutcome, RoomPeopleOutcome } from '../sync/room-create';

import { roomsOn } from './chat-list';
import { defaultSocioId } from './first-run';

// New room (CB-470): the web's create dialog (packages/client's
// CreateRoomDialog) on a phone, the `NewRoom` page sheet from the Chats tab's
// compose menu and Home's Rooms. The owner's feedback reversed the earlier
// plan for making a room: a name, then the socios (company socios only, the first
// one leads) and the people to invite, several of each, each list a native
// sheet with search, the chosen ones as chips on the form; then Create, online
// only (src/sync/room-create.ts). Every other room setting stays the web's.
// Its words are `app.rooms` keys, its refusals worded by code, never the
// server's text. No React Native, so tests/shell runs it under Node.

export const NEW_ROOM_TITLE = roomDialogs('create.title');
/** The web dialog's line under its title. */
export const NEW_ROOM_INTRO = roomDialogs('create.description');
export const ROOM_NAME_LABEL = roomDialogs('create.name');
export const ROOM_NAME_PLACEHOLDER = roomDialogs('create.name-placeholder');
export const ROOM_NAME_MAX = MAX_CHAT_TITLE;
export const CREATE_ROOM = rooms('new.create');
export const SOCIOS_LABEL = rooms('new.socios');
export const PEOPLE_LABEL = rooms('new.people');
export const ADD_SOCIOS = rooms('new.add-socios');
export const ADD_PEOPLE = rooms('new.add-people');
export const SEARCH_SOCIOS = rooms('new.search-socios');
export const SEARCH_PEOPLE = rooms('new.search-people');
/** A picker's Done: the shared button. */
export const PICKER_DONE = ACTIONS.done;
/** The web's hints, in a phone's words: who leads, and that further socios wait for an admin. */
export const SOCIOS_HINT = rooms('new.socios-hint');
export const NO_COMPANY_SOCIO = roomDialogs('create.lead-hint', { context: 'none' });
export const PEOPLE_HINT = rooms('new.people-hint');
export const LEAD = webRooms('picker.lead');
/** "2 chosen", beside a section's Add row. */
export const chosenCount = (count: number): Words => rooms('new.chosen', { count });

/**
 * The Chats tab's compose menu (CB-470): New chat with the default socio, and New room while rooms are on.
 * Its words are the Chats list's, keys of `app.chat` (words.ts); New room's own are `app.rooms`'.
 */
export const NEW_CHAT_ITEM: LineAction = {
    name: 'new-chat',
    label: chat('compose.new-chat'),
    icon: 'square.and.pencil',
};
export const NEW_ROOM_ITEM: LineAction = { name: 'new-room', label: chat('compose.new-room'), icon: 'person.3' };
export const COMPOSE_LABEL = chat('compose.label');

export function composeMenu(input: { canChat: boolean; state: Pick<State, 'settings'> | null }): LineAction[] {
    return [...(input.canChat ? [NEW_CHAT_ITEM] : []), ...(roomsOn(input.state) ? [NEW_ROOM_ITEM] : [])];
}

/** One choice in a picker, or a chip on the form. */
export interface RoomChoice {
    readonly id: string;
    readonly name: string;
    /** A socio's Local, or null for a person. */
    readonly character: LocalId | null;
    /** A person's initials in their tone, or null for a socio. */
    readonly person: PersonMark | null;
}

/** The socios a room may have: the workspace's company socios, not archived (shared's rule), in its order. */
export function roomSocios(dots: readonly Dot[]): RoomChoice[] {
    return dots
        .filter((dot) => roomEligibleSocio(dot))
        .map((dot) => ({ id: dot.id, name: dot.name, character: characterOf(dot), person: null }));
}

/** The people as the picker shows them, by the server's order (by name). */
export function roomPeopleChoices(people: readonly RoomPerson[]): RoomChoice[] {
    return people.map((person) => ({
        id: person.userId,
        name: person.name,
        character: null,
        person: { initials: initials(person.name), tone: PERSON_TONES[toneIndex(person.name, PERSON_TONES.length)]! },
    }));
}

/** The socio the form opens with, as the web's dialog: the default socio when it may lead a room, else the first that may. */
export function startSocios(dots: readonly Dot[], state: Pick<State, 'settings' | 'tasks'> | null): string[] {
    const socios = roomSocios(dots);
    const preferred = defaultSocioId(dots, state);
    const first = socios.find((socio) => socio.id === preferred) ?? socios[0];
    return first === undefined ? [] : [first.id];
}

/** Adds `id` at the end, or takes it out. */
export const toggleChoice = (chosen: readonly string[], id: string): string[] =>
    chosen.includes(id) ? chosen.filter((known) => known !== id) : [...chosen, id];

/** The chosen ones that are still there, in the order chosen. */
export function chosenChoices(choices: readonly RoomChoice[], chosen: readonly string[]): RoomChoice[] {
    const byId = new Map(choices.map((choice) => [choice.id, choice]));
    return chosen.flatMap((id) => {
        const choice = byId.get(id);
        return choice === undefined ? [] : [choice];
    });
}

/** A name or query folded for matching: no accents, lowercase, trimmed. */
export const fold = (text: string) =>
    text
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();

/** A picker's row: its choice, whether it is chosen, and what a screen reader says. */
export interface PickerRow extends RoomChoice {
    readonly checked: boolean;
    readonly lead: boolean;
    /** "Ada", or "Ada, lead". */
    readonly accessibilityLabel: Line;
}

/** The picker's rows matching `query` (any part of the name, ignoring case and accents). */
export function pickerRows(
    choices: readonly RoomChoice[],
    chosen: readonly string[],
    query: string,
    leads = false,
): PickerRow[] {
    const wanted = fold(query);
    return choices
        .filter((choice) => wanted === '' || fold(choice.name).includes(wanted))
        .map((choice) => {
            const lead = leads && chosen[0] === choice.id;
            return {
                ...choice,
                checked: chosen.includes(choice.id),
                lead,
                accessibilityLabel: lead ? rooms('new.lead', { name: choice.name }) : choice.name,
            };
        });
}

/** A chip on the form: its name, the lead said, and its remove button's label. */
export interface RoomChip extends RoomChoice {
    readonly lead: boolean;
    readonly removeLabel: Words;
}

export function roomChips(choices: readonly RoomChoice[], chosen: readonly string[], leads = false): RoomChip[] {
    return chosenChoices(choices, chosen).map((choice, index) => ({
        ...choice,
        lead: leads && index === 0,
        removeLabel: rooms('new.remove', { name: choice.name }),
    }));
}

/** The people picker's line when it has no rows. */
export function peopleNote(people: RoomPeopleOutcome | null, shown: number, query: string): Words | null {
    if (people === null) {
        return rooms('new.loading-people');
    }
    if (people.kind === 'blocked') {
        return ROOM_NEEDS_CONNECTION;
    }
    if (people.kind !== 'done') {
        return rooms('new.people-failed');
    }
    if (shown > 0) {
        return null;
    }
    return people.people.length === 0 || query.trim() === '' ? rooms('new.nobody') : rooms('new.no-one-matches');
}

/** The socios picker's line when it has no rows. */
export const sociosNote = (all: number, shown: number): Words | null =>
    all === 0 ? NO_COMPANY_SOCIO : shown === 0 ? rooms('new.no-socio-matches') : null;

/** Whether Create can go: a name, a socio to lead, nothing in flight, and a connection. */
export const canSubmitRoom = (
    title: string,
    socioIds: readonly string[],
    busy: boolean,
    blocked: RoomCreateBlock | null,
): boolean => title.trim() !== '' && socioIds.length > 0 && !busy && blocked === null;

/** Offline: the workspace makes rooms (its id, who may be in it), so it can't wait in the outbox. */
export const ROOM_NEEDS_CONNECTION = rooms('new.needs-connection');

export const ROOM_BLOCK_COPY: Readonly<Record<RoomCreateBlock, Words>> = {
    offline: ROOM_NEEDS_CONNECTION,
    away: ROOM_NEEDS_CONNECTION,
    'sign-in': rooms('outcomes.blocked.sign-in'),
    update: rooms('outcomes.blocked.update'),
};

export const ROOM_NO_ANSWER = rooms('new.no-answer');
export const ROOM_CREATE_FAILED = rooms('new.failed');

/** A refusal's words, by `code` (the server's `RoomRefusal` and storage refusals) or status, never its text. */
export const NEW_ROOM_REFUSAL_COPY: Readonly<Record<string, Words>> = {
    invalid: rooms('new.refused.invalid', { max: MAX_CHAT_TITLE }),
    invalid_title: rooms('new.refused.invalid-title', { max: MAX_CHAT_TITLE }),
    rooms_off: rooms('outcomes.refused.rooms-off'),
    personal_socio: rooms('new.refused.personal-socio'),
    not_found: rooms('new.refused.not-found'),
    not_eligible: rooms('new.refused.not-eligible'),
    'http-401': rooms('outcomes.blocked.sign-in'),
    'http-403': rooms('new.refused.forbidden'),
    'http-429': rooms('outcomes.refused.too-many'),
};

/** What an outcome says on the form, or null when it worked (or another create is going). */
export function roomCreateCopy(outcome: RoomCreateOutcome): Words | null {
    switch (outcome.kind) {
        case 'done':
        case 'busy':
            return null;
        case 'blocked':
            return ROOM_BLOCK_COPY[outcome.reason];
        case 'no-answer':
            return ROOM_NO_ANSWER;
        case 'refused':
            return NEW_ROOM_REFUSAL_COPY[outcome.reason] ?? ROOM_CREATE_FAILED;
    }
}

/**
 * How long Create waits, once the chat list holds the room, before the sheet goes and the room
 * opens. On Android the Chats tab's list under the sheet takes the new row as the list fills, and
 * the sheet's removal in the same moment stopped the app (Fabric's `addViewAt`: a view that still
 * had its parent, CB-470); 300 ms lets the row mount first. iOS goes at once.
 */
export const ROOM_OPEN_DELAY_MS = 300;
export const roomOpenDelay = (os: string): number => (os === 'android' ? ROOM_OPEN_DELAY_MS : 0);

/** Leaving New room with something chosen asks first (CB-421): Discard closes it, Cancel stays. */
export const DISCARD_ROOM_QUESTION = rooms('new.discard-question');
export const DISCARD_ROOM = { name: 'discard', label: ACTIONS.discard, destructive: true } as const;

/** Whether leaving asks: a name typed, someone added, or the socios changed from the ones it opened with. */
export function newRoomAsks(
    title: string,
    socioIds: readonly string[],
    userIds: readonly string[],
    startIds: readonly string[],
): boolean {
    return (
        title.trim() !== '' ||
        userIds.length > 0 ||
        socioIds.length !== startIds.length ||
        socioIds.some((id, index) => startIds[index] !== id)
    );
}
