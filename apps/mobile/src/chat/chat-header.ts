import { fitName } from '@socio/shared/rooms/room-view';

import { chat as line, type Words } from '../i18n/words';
import { type SaveChatPageResult, SAVED_PAGE_TITLE_MAX } from '../sync/save-chat-page';

import { COMPOSER_PLACEHOLDER } from './composer';
import type { LineAction } from './long-press';

// A private chat's header (the web's ChatHeader in modules/chat/Chat.tsx; the
// PWA comparison's 2.1 and 2.5): the socio's mascot, name and status line
// ("Here with you"), the model picker (model-picker.ts), the web's Save as page
// and Schedule a task as icon buttons after it, and the "…" menu with both too. The composer names the socio
// ("Message Sebas…"). Its words are keys of `app.chat` (words.ts), said by the
// screen; the socio's name is data. No React Native: tests/chat runs it under Node.

/** The web's status line under the socio's name while it can answer. */
export const HERE_WITH_YOU = line('header.here');
/** The web's status line while the workspace pauses every socio. */
export const SOCIO_PAUSED = line('header.paused');
/** A socio the phone doesn't know the name of yet. */
export const YOUR_SOCIO = line('header.your-socio');

/** The socio's status line: the web's words. */
export function socioStatus(paused: boolean): Words {
    return paused ? SOCIO_PAUSED : HERE_WITH_YOU;
}

/** The socio line's one screen-reader label: its name and status ("Sebas, Here with you"). */
export const socioLineLabel = (socio: string | null, status: Words): Words =>
    line('header.socio-line', { socio: socio ?? YOUR_SOCIO, status });

/** The composer's placeholder: the web's "Message Sebas…", else the plain "Message" while the socio isn't known. */
export function chatPlaceholder(socio: string | null): Words {
    return socio === null || socio.trim() === ''
        ? COMPOSER_PLACEHOLDER
        : line('composer.placeholder-named', { socio: fitName(socio.trim()) });
}

/** The composer's label for screen readers: the placeholder without its ellipsis. */
export function chatInputLabel(socio: string | null): Words {
    return socio === null || socio.trim() === ''
        ? COMPOSER_PLACEHOLDER
        : line('composer.input-label', { socio: fitName(socio.trim()) });
}

/** The header's "…" button. */
export const CHAT_MENU_LABEL = line('header.menu');
export const SAVE_AS_PAGE: LineAction = { name: 'save-page', label: line('header.save-page') };
/** Schedule a task opens the web: the app has no way to make a task yet. */
export const SCHEDULE_TASK: LineAction = { name: 'schedule', label: line('header.schedule') };

/** Save as page while a reply is still being written: the web's words, not choosable until it ends. */
export const SAVE_AS_PAGE_RUNNING: LineAction = {
    name: 'save-page',
    label: line('header.save-page-running'),
    disabled: true,
};

/**
 * The "…" menu of a private chat: Save as page, and Schedule a task. A new chat
 * not created yet has neither. While a reply runs, Save as page shows but can't
 * be chosen (the web's ChatHeader disables it then).
 */
export function chatMenu(local: boolean, running = false): LineAction[] {
    if (local) {
        return [];
    }
    return [running ? SAVE_AS_PAGE_RUNNING : SAVE_AS_PAGE, SCHEDULE_TASK];
}

/** The web's title prompt for Save as page. */
export const SAVE_PAGE_TITLE = line('header.save-page');
export const SAVE_PAGE_LABEL = line('header.page-title');

/** What Save as page says for an outcome that isn't `done`, by its code (save-chat-page.ts's outcomes). */
export const SAVE_PAGE_COPY: Readonly<Record<Exclude<SaveChatPageResult['outcome'], 'done'>, Words>> = {
    offline: line('header.save-page-outcome.offline'),
    'no-answer': line('header.save-page-outcome.no-answer'),
    invalid: line('header.save-page-outcome.invalid', { max: SAVED_PAGE_TITLE_MAX }),
    refused: line('header.save-page-outcome.refused'),
    failed: line('header.save-page-outcome.failed'),
};
/** The server's limit on a page title (`POST /conversations/:id/page`). */
export const PAGE_TITLE_MAX = 160;

/** Where Schedule a task opens: the chat on the web, whose header schedules it (its dialog has no path). */
export const scheduleTaskHref = (threadId: string) => `/chats/${encodeURIComponent(threadId)}`;
