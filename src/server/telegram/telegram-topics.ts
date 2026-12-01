import type { Api } from 'grammy';
import type { Message as TelegramMessage } from 'grammy/types';

import type { ChatSkill } from '@socio/foundation/skills/chat-skill';
import { ROOM_TOPIC_COMMAND, ROOM_TOPIC_COMMAND_DESCRIPTION } from '@socio/shared/rooms/room-telegram';

import type { ServerKey, ServerT } from '../i18n/contract.js';
import type { TopicRedeemResult } from '../rooms/contract.js';

import { telegramMenu } from './telegram-direct.js';

/**
 * Group chats and forum topics with Rooms (CB-214): what the channel says
 * and parses there. A forum topic bound to a room is where socios work in
 * a group (CB-145's "socios in groups"): a room member addresses the bot
 * (a mention, a reply to it, or a command naming it) and their message is
 * a room turn as them; anyone else is told once why not, and nothing of
 * theirs reaches the room. A topic nobody bound stays a legacy team topic,
 * exactly as before.
 */

/**
 * What someone who addresses the bot in a bound topic is told, once, by
 * why the socio won't read them: not linked, not in the topic's room, or
 * the room takes no work (archived, unlinked, Rooms off).
 */
export const TOPIC_NOTICES = {
    unlinked: 'telegram.bot:topic.unlinked',
    not_member: 'telegram.bot:topic.not_member',
    closed: 'telegram.bot:topic.closed',
} as const satisfies Record<string, ServerKey>;

/** What the bot answers a code posted in a topic, in the reader's words (`t`). */
export function bindReply(result: TopicRedeemResult, t: ServerT): string {
    if (result.ok) {
        return t(result.converted ? 'telegram.bot:bind.converted' : 'telegram.bot:bind.linked', {
            room: result.title,
        });
    }
    switch (result.reason) {
        case 'expired':
            return t('telegram.bot:bind.expired');
        case 'used':
            return t('telegram.bot:bind.used');
        case 'not_topic':
            return t('telegram.bot:bind.not_topic');
        case 'not_group_admin':
            return t('telegram.bot:bind.not_group_admin');
        case 'wrong_topic':
            return t('telegram.bot:bind.wrong_topic');
        case 'conflict':
            return t('telegram.bot:bind.conflict');
        case 'room_bound':
            return t('telegram.bot:bind.room_bound');
        case 'rooms_off':
            return t('telegram.bot:bind.rooms_off');
        case 'archived':
            return t('telegram.bot:bind.archived');
        case 'not_allowed':
            return t('telegram.bot:bind.not_allowed');
        case 'invalid':
        default:
            return t('telegram.bot:bind.invalid');
    }
}

/**
 * The forum topic a group message is in: its thread id, `general` for a
 * forum's General topic (which carries none), none outside a forum. As
 * the adapter keys conversations (`deriveConversationKey`): in a group
 * that is no forum, a reply's thread id is no topic.
 */
export function forumTopicOf(
    message: Pick<TelegramMessage, 'chat' | 'message_thread_id'>,
    forum: boolean,
): string | null {
    if (message.chat.type === 'private' || !forum) {
        return null;
    }
    return message.message_thread_id !== undefined ? String(message.message_thread_id) : 'general';
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether a group message addresses the bot, as the adapter answers one:
 * it mentions `@bot` (a command naming it, `/compact@bot`, does too) or
 * replies to one of the bot's messages.
 */
export function addressesBot(
    message: Pick<TelegramMessage, 'text' | 'caption' | 'reply_to_message'>,
    bot: { username?: string; id?: string },
) {
    const text = message.text ?? message.caption ?? '';
    if (bot.username && new RegExp(`@${escape(bot.username)}\\b`, 'i').test(text)) {
        return true;
    }
    return bot.id !== undefined && String(message.reply_to_message?.from?.id ?? '') === bot.id;
}

/**
 * `/bind <code>` in a group, when it is for this bot: it names the bot
 * (`/bind@bot`, as Telegram's menu writes it) or replies to it. A bare
 * `/bind` is someone else's (CB-145: a bare command in a group is not
 * the bot's). The code, or an empty one when none was given.
 */
export function bindCommandOf(
    message: Pick<TelegramMessage, 'text' | 'reply_to_message'>,
    bot: { username?: string; id?: string },
): { code: string } | undefined {
    const match = /^\/([A-Za-z_]+)(?:@(\w+))?(?:\s+(\S+))?\s*$/.exec(message.text?.trim() ?? '');
    if (!match || match[1].toLowerCase() !== ROOM_TOPIC_COMMAND) {
        return;
    }
    const named = match[2]?.toLowerCase();
    const repliedToBot = bot.id !== undefined && String(message.reply_to_message?.from?.id ?? '') === bot.id;
    if (named ? named !== bot.username?.toLowerCase() : !repliedToBot) {
        return;
    }
    return { code: match[3] ?? '' };
}

/** `/bind` in the command menu of a group's admins. */
const BIND = {
    name: ROOM_TOPIC_COMMAND,
    description: ROOM_TOPIC_COMMAND_DESCRIPTION,
};

/**
 * Telegram's command menus in groups: the chat skills for everyone (a
 * skill a member runs in a bound topic is a room turn, as in the app),
 * and `/bind` first for the group's admins, who alone can link a topic.
 * Direct messages keep their own menu (CB-145).
 */
export function telegramGroupMenus(skills: readonly ChatSkill[]) {
    return {
        all_group_chats: telegramMenu(skills, []),
        all_chat_administrators: telegramMenu(skills, [BIND]),
    };
}

/** Registers the group menus when they changed; the key registered. */
export async function refreshGroupMenus(
    api: Pick<Api, 'setMyCommands'>,
    skills: readonly ChatSkill[],
    last: string | undefined,
) {
    const menus = telegramGroupMenus(skills);
    const key = JSON.stringify(menus);
    if (key === last) {
        return key;
    }
    for (const [type, commands] of Object.entries(menus)) {
        await api.setMyCommands(commands, {
            scope: { type: type as keyof typeof menus },
        });
    }
    return key;
}
