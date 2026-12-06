import { normalizeRole } from '@socio/shared/roles';
import type { Dot } from '@socio/shared/types';

import type { MenuAction } from '../chat/long-press';
import { pages as line, spaces, webChat, webPages, type Words } from '../i18n/words';
import type { PageChatContext, PageChatOutcome } from '../sync/page-conversation';
import type { ShellWorkspace } from '../sync/shell';

// The page conversation's view (CB-499; the web's PageConversation in
// packages/client/src/modules/pages): the page's bar button, the socio picker,
// what to set up first, and the words for an open that didn't go. The chat
// itself is the app's chat screen (screens/chat.tsx), with the page as its
// banner ("Working on <title>", the web's `page-chat-context`).
// - **The socios** are the web's choices: every socio not archived that works in
//   the page's Space (`spaceIds`), oldest first as the server lists them. The
//   web's dock opens on the first; the phone's bar button opens the chat with the
//   only one at once, and with several is a menu of them (a UIMenu on iOS,
//   Material's popup on Android), as the web's Select.
// - **Set up first** (the web's ChatSetup): no socio in the Space says so (an
//   admin is pointed at the web, where they make one), and a workspace whose
//   assistant isn't set up (`setup.missing`) says to connect it there.
// - **A save still waiting** holds the open (the web saves first, `beforeChat`,
//   and refuses with its line while it can't): the socio reads the saved page.
// Its words are keys (words.ts): the phone's own of `app.pages`, the web's page chat's (`pages`)
// and its strip's (`chat`'s `page-context`) where the phone says what the web says. A socio's name
// and the page's title are data. No React Native, so tests/shell runs it under Node.

/** The bar button's words, for screen readers. */
export const PAGE_CHAT_LABEL = line('reader.ask');
export const PAGE_CHAT_HINT = line('reader.ask-hint');
/** The web's heading over the open chat, the menu's and the alerts' title. */
export const PAGE_CHAT_TITLE = webPages('chat.label');
/** The chat's banner: the web's "Working on <pageLink>{{title}}</pageLink>"; the title opens the page. */
export const pageContextLine = (title: string): Words => webChat('page-context', { title });
export const PAGE_CONTEXT_HINT = spaces('library.opens-page');

/** The web's ChatSetup lines, with "socio" for the web's "specialist". */
export const NO_PAGE_SOCIO_ADMIN = line('chat.no-socio-admin');
export const NO_PAGE_SOCIO = line('chat.no-socio');
export const PAGE_CHAT_SETUP = webPages('chat.setup.connect');
/** The web's `beforeChat` refusal: the page has a save that hasn't gone. */
export const PAGE_CHAT_UNSAVED = webPages('chat.save-first');

export const PAGE_CHAT_NEEDS_CONNECTION = line('chat.needs-connection');
export const PAGE_CHAT_NO_ANSWER = line('chat.no-answer');
export const PAGE_CHAT_FAILED = webPages('chat.failed');

/** A socio the person may ask about the page. */
export interface PageChatSocio {
    readonly id: string;
    readonly name: string;
}

/** What the bar button does. */
export type PageChatEntry =
    /** Opens the chat with a socio: the only one at once, else from the menu. */
    | { readonly kind: 'socios'; readonly socios: readonly PageChatSocio[] }
    /** Something to set up first: its line, and whether the web is where to do it. */
    | { readonly kind: 'setup'; readonly line: Words; readonly web: boolean };

const byOldest = (a: Dot, b: Dot) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The web's `dots`: not archived, in the page's Space, oldest first. */
export function pageChatSocios(dots: readonly Dot[], spaceId: string): PageChatSocio[] {
    return dots
        .filter((dot) => !dot.archivedAt && dot.spaceIds.includes(spaceId))
        .sort(byOldest)
        .map((dot) => ({ id: dot.id, name: dot.name }));
}

/** The bar button's entry, as the web's PageConversation picks its view. */
export function pageChatEntry(input: {
    readonly dots: readonly Dot[];
    readonly spaceId: string;
    readonly workspace: Pick<ShellWorkspace, 'setup'> | null;
    readonly role: string | null | undefined;
}): PageChatEntry {
    const socios = pageChatSocios(input.dots, input.spaceId);
    if (socios.length === 0) {
        // An older server may still send the retired `operator` role (CB-390).
        const admin = normalizeRole(input.role) === 'admin';
        return { kind: 'setup', line: admin ? NO_PAGE_SOCIO_ADMIN : NO_PAGE_SOCIO, web: admin };
    }
    const missing: unknown = input.workspace?.setup?.missing;
    if (Array.isArray(missing) && missing.length > 0) {
        return { kind: 'setup', line: PAGE_CHAT_SETUP, web: true };
    }
    return { kind: 'socios', socios };
}

const SOCIO_ACTION = 'socio:';

/** The menu's actions for several socios: one per socio, by name. */
export const pageChatActions = (socios: readonly PageChatSocio[]): MenuAction[] =>
    socios.map((socio) => ({ name: `${SOCIO_ACTION}${socio.id}`, label: socio.name }));

/** The socio a menu action names, or null. */
export const socioOfAction = (name: string): string | null =>
    name.startsWith(SOCIO_ACTION) && name.length > SOCIO_ACTION.length ? name.slice(SOCIO_ACTION.length) : null;

const SIGN_IN_AGAIN = line('chat.sign-in');

/** The words for an open that didn't go, by status (the route's errors carry no code), never the server's text. */
const REFUSAL_COPY: Readonly<Record<string, Words>> = {
    'http-400': line('chat.refused.choose-socio'),
    'http-401': SIGN_IN_AGAIN,
    'http-403': line('chat.refused.forbidden'),
    'http-404': line('chat.refused.gone'),
    'http-409': line('chat.refused.creating'),
    'http-410': line('chat.refused.gone'),
    'http-429': line('chat.refused.too-many'),
};

/** What an open says, or null when it worked. */
export function pageChatCopy(outcome: PageChatOutcome): Words | null {
    switch (outcome.kind) {
        case 'done':
            return null;
        case 'blocked':
            return outcome.reason === 'sign-in'
                ? SIGN_IN_AGAIN
                : outcome.reason === 'update'
                  ? line('chat.update')
                  : PAGE_CHAT_NEEDS_CONNECTION;
        case 'no-answer':
            return PAGE_CHAT_NO_ANSWER;
        case 'refused':
            return REFUSAL_COPY[outcome.reason] ?? PAGE_CHAT_FAILED;
    }
}

/** A route in the stack, as React Navigation's state has it. */
export interface StackRoute {
    readonly name: string;
    readonly params?: object;
}

/**
 * What the banner's title does: back to the page when the chat was opened from it (the route
 * under the chat), else the page pushed. A second copy of the page under itself is never made.
 */
export function pageContextTap(routes: readonly StackRoute[], index: number, page: PageChatContext): 'back' | 'push' {
    const under = index > 0 ? routes[index - 1] : undefined;
    const params = (under?.params ?? {}) as { spaceId?: unknown; pageId?: unknown };
    return under?.name === 'Page' && params.pageId === page.id && params.spaceId === page.spaceId ? 'back' : 'push';
}

/**
 * The banner's words, said (`say(pageContextLine(title))`), cut at the web's `<pageLink>` tags: the
 * words before the title, the title, and after, so the title is drawn as the link it is, wherever a
 * language puts it. Words without the tags are all before. The screen reader's label is the three joined.
 */
export function pageContextParts(said: string): {
    readonly before: string;
    readonly title: string;
    readonly after: string;
} {
    const match = /^([\s\S]*)<pageLink>([\s\S]*)<\/pageLink>([\s\S]*)$/.exec(said);
    return match === null
        ? { before: said, title: '', after: '' }
        : { before: match[1] ?? '', title: match[2] ?? '', after: match[3] ?? '' };
}
