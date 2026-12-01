import { isTurnFailure, timeLimitOf, turnFailureKind } from '@socio/shared/turn-failures';

import type { ServerKey, ServerTextShape, ServerT } from '../i18n/contract.js';

/**
 * The bot's own words (`telegram.bot`), in the language of whoever it
 * writes to. Every message the bot sends is sent without a `parse_mode`
 * (plain text: Telegram reads no markup in it), so a value is written as
 * it is, never escaped, and no translation can add markup: a `<b>` or a
 * `*` in a dictionary shows as those characters. The channel's own posts
 * in a turn's conversation go through `plainPost`, not the adapter's
 * Markdown-to-HTML rendering.
 */

/** Who the bot writes to: a linked Socio person, and Telegram's `language_code` for them. */
export interface BotReader {
    /** The linked Socio person, when there is one: their own language (`localeFor`). */
    readonly userId?: string | null;
    /** Telegram's `from.language_code` (an IETF tag), for a sender no one linked. */
    readonly languageCode?: string | null;
}

/**
 * The locale to write to `reader` in: a linked person's (`localeFor`:
 * their saved preference, else en-US), else Telegram's language code
 * negotiated over the offered locales, else en-US.
 */
export const botLocale = (text: ServerTextShape, reader: BotReader) =>
    reader.userId ? text.localeFor(reader.userId) : text.negotiate([reader.languageCode]);

/** `t` for one locale, as plain text (the bot sends no parse mode). */
export const botT =
    (text: ServerTextShape, locale: string): ServerT =>
    (key, values) =>
        text.t(locale, key, values, 'plain');

/** `t` for `reader` (`botLocale`), as plain text. */
export const botTFor = (text: ServerTextShape, reader: BotReader) => botT(text, botLocale(text, reader));

/**
 * A failed turn's message in the reader's words: the fixed text of a
 * known kind (`TURN_FAILURE_MESSAGES`, the RUN_ERROR's `code`) is
 * translated; anything else is sent as it came.
 */
export function failureText(t: ServerT, message: string, code?: unknown): string {
    if (!isTurnFailure(code) || turnFailureKind(message) !== code) {
        return message;
    }
    if (code === 'time_limit') {
        const limit = timeLimitOf(message);
        return limit === undefined
            ? t('telegram.bot:failure.time_limit')
            : t('telegram.bot:failure.time_limit', { context: 'of', limit });
    }
    return t(`telegram.bot:failure.${code}` satisfies ServerKey);
}

/** What `silentReply` says: no text, and the tools the turn used, if any. */
export function silentText(t: ServerT, tools: readonly string[]) {
    const names = [...new Set(tools)].slice(0, 5);
    return names.length
        ? t('telegram.bot:turn.silent', { context: 'tools', tools: names })
        : t('telegram.bot:turn.silent');
}

/**
 * A message the channel posts in a turn's conversation (`thread.post`) as
 * plain text: the adapter's own rendering would read it as Markdown and
 * send HTML, so a `*` or `_` in a name or a translation would turn into
 * formatting. `TelegramChannel` sends these itself, with no parse mode, to
 * the same chat, topic and message the adapter would have answered.
 */
export const plainPost = (text: string) => ({ raw: { socioPlainText: text } });

/** The text of a `plainPost`, as it reaches the adapter's `post`; undefined for anything else. */
export function plainPostText(ir: unknown): string | undefined {
    if (!Array.isArray(ir) || ir.length !== 1) {
        return undefined;
    }
    const node = ir[0] as { type?: unknown; props?: { value?: unknown } } | undefined;
    const value = node?.type === 'raw' ? (node.props?.value as { socioPlainText?: unknown } | undefined) : undefined;
    return typeof value?.socioPlainText === 'string' ? value.socioPlainText : undefined;
}
