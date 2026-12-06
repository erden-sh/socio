import type { Conversation, Dot, State } from '@socio/shared/types';

import { chatInputLabel, chatPlaceholder } from '../chat/chat-header';
import { chat, home, type Line, webComposer, webHome, type Words } from '../i18n/words';
import { DraftError, type Drafts, newChatDraft } from '../sync/chat-drafts';
import type { ShellWorkspace } from '../sync/shell';

import { chatList } from './chat-list';
import { homeSocios, type SocioRow } from './home';

// The first run: with no chats
// yet, Home opens New chat with the default socio chosen, a socio picker at
// the top (ChatGPT's model picker) and the privacy line. Home
// shows it, through `useFirstRun` and
// `FirstRun` (src/screens/first-run.tsx). No React Native, so tests/shell runs
// it under Node on seeded collections.
// - Only once the scope knows there are none: both shell rows have come (the
//   state row says whether rooms count, the workspace row brought the chats),
//   and no chat shows in the chat list (rooms included, while they're on), so
//   someone invited to a room lands on their chats. With no socio there is
//   nothing to chat with, and Home stays.
// - The default socio is the web's `homeDot`: the one picked, while it is
//   still there, else the first not archived, oldest first.
// - No model: the web's NoInferenceNotice, from the workspace row's
//   `setup.inference` (`State.configured` is the research runs' set-up, not
//   chat's model). A socio set to its own model needs the person's model
//   options, which nothing here fetches, so it says nothing, as the web
//   does while they load.
// - Its composer sends the first message as a new chat: the
//   screen then opens that chat under its local id.
// - New chat, at any time: the same
//   screen as its own route (`NewChat`, screens/new-chat.tsx), from Home's New
//   chat, a socio row's new-chat button and the Chats tab's compose button.
//   `newChatView` is its view, with no condition on the chat list, opening on
//   the socio it was asked for (else the default).
// - Starter prompts (CB-359): the web's three new-chat starters, the same for
//   every socio, above the composer while the chat has no message yet. A tap
//   fills the box with the starter, as the web's `setPrompt(text)` does; it
//   never sends. They are off while no model is available (the web's
//   `disabled={!usable}`).

// Its words are lines (words.ts): `app.home` keys, and the web's where the phone says the same
// (the starters, a socio's new-chat button, the no-model lines); a socio's name and instructions
// are data, as they are.

/** New chat, as a socio's page's compose button says it (the Chats tab's compose menu's `NEW_CHAT_ITEM`). */
export const NEW_CHAT_LINE = chat('compose.new-chat');

/** A socio row's new-chat button (the web's `dot-new-chat`, `shell.home:new-chat-with`). */
export const newChatWithLabel = (socio: string): Words => webHome('new-chat-with', { name: socio });

/** A short form of the web guide's privacy note (packages/client/src/modules/onboarding/guides.ts). */
export const PRIVACY_LINE = home('new-chat.privacy');

/**
 * The web's new-chat starters (packages/client/src/views/ChatViews.tsx,
 * `STARTERS`), in its order, by their keys in the web's `chat.composer:new.starters`;
 * tests/shell/first-run.test.ts reads the web's file to keep them the same.
 */
export const STARTERS = ['think', 'research', 'plan'] as const;

export type StarterKey = (typeof STARTERS)[number];

/** A starter's words: the web's key. */
export const starterLine = (key: StarterKey): Words => webComposer(`new.starters.${key}`);

/** What a starter does, for screen readers. */
export const STARTER_HINT = home('new-chat.starter-hint');

/** The starters' group, for screen readers. */
export const STARTERS_LABEL = home('new-chat.starters');

/** The socio picker's label: the socio the new chat is with. */
export const pickerLabel = (name: string): Words => home('new-chat.picker', { name });

/** What the socio picker does, for screen readers. */
export const PICKER_HINT = home('new-chat.picker-hint');

/** A socio's line in the picker: its description, after the web's "Personal" badge for someone's own. */
export const pickerSubtitle = (socio: Pick<FirstRunSocio, 'personal' | 'blurb'>): Line =>
    socio.personal ? home('new-chat.personal', { blurb: socio.blurb }) : socio.blurb;

/** What a screen reader says for a socio in the picker: its name, Personal and chosen where they hold. */
export function pickerRowLabel(socio: Pick<FirstRunSocio, 'name' | 'personal'>, chosen: boolean): Line {
    if (!socio.personal && !chosen) {
        return socio.name;
    }
    return home('new-chat.row', {
        name: socio.name,
        context: socio.personal && chosen ? 'both' : socio.personal ? 'personal' : 'chosen',
    });
}

/** The chosen socio's name over New chat, with the "Personal" badge for someone's own. */
export const chosenHeading = (socio: Pick<FirstRunSocio, 'name' | 'personal'>): Line =>
    socio.personal ? home('new-chat.heading-personal', { name: socio.name }) : socio.name;

export interface StarterPrompt {
    readonly key: StarterKey;
    /** What fills the box, and what the card says. */
    readonly line: Words;
    /** Off while no model is available to the person, as the web's are. */
    readonly enabled: boolean;
}

/** The no-model lines, by the code the workspace row gives: the chat failure's keys, which say the same. */
export const NO_INFERENCE_COPY = {
    connect: chat('failures.you.no-inference'),
    operator: chat('failures.you.no-inference-operator'),
} as const satisfies Record<'connect' | 'operator', Words>;

/**
 * A tap on a starter: the socio's new-chat box holds exactly its text (its words in the
 * app's language), in place of what was there (the web's `setPrompt(text)`). Nothing is sent. False when
 * the draft is locked (a newer build's), which keeps what it holds.
 */
export function fillStarter(drafts: Pick<Drafts, 'write'>, socioId: string, text: string): boolean {
    try {
        drafts.write(newChatDraft(socioId), text);
        return true;
    } catch (error) {
        if (error instanceof DraftError) {
            return false;
        }
        throw error;
    }
}

/** A socio in the picker: Home's row, and whether it is someone's own (the web's "Personal" badge). */
export interface FirstRunSocio extends SocioRow {
    readonly personal: boolean;
}

export interface FirstRunView {
    /** The picker's socios, oldest first. */
    readonly socios: readonly FirstRunSocio[];
    /** The one the new chat is with. */
    readonly chosen: FirstRunSocio;
    /** The composer's label, which names the socio. */
    readonly composerLabel: Words;
    /** The composer's placeholder, the web's "Message Sebas…". */
    readonly composerPlaceholder: Words;
    readonly privacy: Words;
    /** NO_INFERENCE_COPY's line when no model is available to the person, else null. */
    readonly noInference: Words | null;
    /** The person may connect their own subscription (Account → Inference, on the web). */
    readonly canConnect: boolean;
    /** The web's starters, above the composer. */
    readonly starters: readonly StarterPrompt[];
}

export interface FirstRunInput {
    readonly chats: readonly Conversation[];
    readonly dots: readonly Dot[];
    readonly state: Pick<State, 'settings' | 'tasks'> | null;
    readonly workspace: Pick<ShellWorkspace, 'setup'> | null;
    /** The socio the person picked, if any. */
    readonly picked?: string | null;
}

/** The workspace row's chat model availability, or null when it doesn't say (an older server). */
function availability(workspace: Pick<ShellWorkspace, 'setup'> | null) {
    const inference: unknown = workspace?.setup?.inference;
    return inference !== null && typeof inference === 'object'
        ? (inference as NonNullable<ShellWorkspace['setup']['inference']>)
        : null;
}

/** The web's NoInferenceNotice line for a new chat with `dot` (NO_INFERENCE_MESSAGES' words), or null. */
export function noInferenceMessage(
    dot: Pick<Dot, 'inference'>,
    workspace: Pick<ShellWorkspace, 'setup'> | null,
): Words | null {
    if (dot.inference !== undefined && dot.inference !== null) {
        return null;
    }
    const inference = availability(workspace);
    if (inference === null || inference.available !== false) {
        return null;
    }
    return inference.byoAllowed === true ? NO_INFERENCE_COPY.connect : NO_INFERENCE_COPY.operator;
}

/** The first-run screen's view, or null when Home shows its lists. */
export function firstRun(input: FirstRunInput): FirstRunView | null {
    const { chats, dots, state } = input;
    if (state === null || chatList(chats, dots, state).length > 0) {
        return null;
    }
    return newChatView(input);
}

/** The socio a new chat opens on with none asked for: the oldest not archived (the web's `homeDot`), or null. */
export function defaultSocioId(dots: readonly Dot[], state: Pick<State, 'settings' | 'tasks'> | null): string | null {
    return homeSocios(dots, state)[0]?.id ?? null;
}

/**
 * New chat's view at any time (the `NewChat` route): the picker's socios, the
 * one `picked` while it is still there (else the default), the privacy line
 * and the no-model line. Null until both shell rows have come, or with no socio.
 */
export function newChatView({
    dots,
    state,
    workspace,
    picked = null,
}: Omit<FirstRunInput, 'chats'>): FirstRunView | null {
    if (state === null || workspace === null) {
        return null;
    }
    const byId = new Map(dots.map((dot) => [dot.id, dot]));
    const socios = homeSocios(dots, state).map((row) => {
        const owner = byId.get(row.id)?.ownerId;
        return { ...row, personal: typeof owner === 'string' && owner !== '' };
    });
    const chosen = socios.find((socio) => socio.id === picked) ?? socios[0];
    if (chosen === undefined) {
        return null;
    }
    const dot = byId.get(chosen.id);
    const noInference = dot === undefined ? null : noInferenceMessage(dot, workspace);
    return {
        socios,
        chosen,
        composerLabel: chatInputLabel(chosen.name),
        composerPlaceholder: chatPlaceholder(chosen.name),
        privacy: PRIVACY_LINE,
        noInference,
        canConnect: availability(workspace)?.byoAllowed === true,
        starters: STARTERS.map((key) => ({ key, line: starterLine(key), enabled: noInference === null })),
    };
}
