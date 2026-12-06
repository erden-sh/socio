import { chat as line } from '../i18n/words';
import { newChatWithLabel } from '../shell/first-run';

import type { LineAction } from './long-press';
import { MODEL_SHEET_TITLE, modelTrigger } from './model-picker';

// The socio's menu in a private chat's bar (a TestFlight ask, 2026-12-05: "tapping
// the socio's avatar and title should offer more actions"). The title, the socio's
// mascot and name over the model, opens it as a native menu; it opened the Model
// sheet alone before. The web's chat header has no menu on the socio: its actions
// come from the web's socio menu in the sidebar (DotMenu, modules/chat/dot-menu.tsx)
// and the socio's page (DotHome), as far as the app has them:
// - New chat with <socio>: the web's `shell.home:new-chat-with`, as Home's socio rows
//   say it. Not for an archived socio, which takes no new chats (the web's DotHome).
// - Open socio page: the app's socio page (CB-431, the web's DotHome).
// - Model: the Model sheet, unchanged. Not on a new chat not created yet, and dimmed
//   while a reply is still being written (the web's picker is disabled then).
// - Socio settings: the web's Settings dialog is on the socio's page there, and the
//   app has no settings of its own, so it opens that page in the browser. Only for
//   the socio's owner or an admin, and not for an archived socio (the web's rule).
// The web's Rename, its permission switches, Activity, Soul and Archive aren't here:
// the app has none of them. Pause and Resume are the workspace's, for every socio
// (Home's ⋯), not one socio's. A room has several socios; its bar is unchanged.
// No React Native: tests/chat runs it under Node.

/** The title's hint for screen readers: it opens the socio's menu. */
export const SOCIO_MENU_HINT = line('header.socio-menu-hint');
export const OPEN_SOCIO_PAGE = line('header.open-socio');
export const SOCIO_SETTINGS_ON_WEB = line('header.socio-settings');

/** What the socio's menu knows about the chat and its socio. */
export interface SocioMenuInput {
    /** The socio as the phone holds it, or null while it isn't known (its id or name missing). */
    readonly socio: {
        readonly name: string;
        readonly archived: boolean;
        /** The person may change its settings: its owner, or an admin (the web's `admin || mine`). */
        readonly editable: boolean;
    } | null;
    /** A new chat not created yet: it has no model to choose (the picker's `local`). */
    readonly local: boolean;
    /** A reply is still being written. */
    readonly running: boolean;
}

/** The socio's menu: its actions in order, each hidden when the person can't use it. */
export function socioMenu(input: SocioMenuInput): LineAction[] {
    const socio = input.socio;
    const actions: LineAction[] = [];
    if (socio !== null && !socio.archived) {
        actions.push({ name: 'new-chat', label: newChatWithLabel(socio.name) });
    }
    if (socio !== null) {
        actions.push({ name: 'open-socio', label: OPEN_SOCIO_PAGE });
    }
    // The picker's own rule (model-picker.ts): none on a new chat, its running hint while a reply runs.
    const model = modelTrigger({ local: input.local, running: input.running });
    if (model.chevron) {
        actions.push(
            model.disabled
                ? { name: 'model', label: model.hint ?? MODEL_SHEET_TITLE, disabled: true }
                : { name: 'model', label: MODEL_SHEET_TITLE },
        );
    }
    if (socio !== null && socio.editable && !socio.archived) {
        actions.push({ name: 'socio-settings', label: SOCIO_SETTINGS_ON_WEB });
    }
    return actions;
}

/** Whether the person may change a socio's settings: an admin, or the socio's owner (the web's DotHome). */
export function canEditSocio(input: {
    readonly admin: boolean;
    readonly ownerId: string | null | undefined;
    readonly userId: string | null | undefined;
}): boolean {
    if (input.admin) {
        return true;
    }
    return typeof input.ownerId === 'string' && input.ownerId !== '' && input.ownerId === input.userId;
}

/** Where Socio settings opens: the socio's page on the web, whose Settings button opens its dialog (no path). */
export const socioSettingsHref = (socioId: string) => `/dots/${encodeURIComponent(socioId)}`;
