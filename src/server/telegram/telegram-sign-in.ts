import { SIGN_IN_LINK_SECONDS, type SignInLink } from '@socio/foundation/auth/sign-in-links';
import { formatCode } from '@socio/shared/device-sign-in';

import type { SignInLinkSender } from '../auth/contract.js';
import type { ServerT, ServerTextShape } from '../i18n/contract.js';

import type { ChannelShape, LinksShape } from './contract.js';
import { botTFor } from './telegram-text.js';

const MINUTES = Math.round(SIGN_IN_LINK_SECONDS / 60);

/**
 * The message a sign-in link travels in, in its person's words: a note
 * and the link, or the code and how to use it (as `signInLinkMessage`
 * words them for email).
 */
export const telegramSignInMessage = (link: SignInLink, t: ServerT) =>
    link.kind === 'code'
        ? t('telegram.bot:sign_in.code', { code: formatCode(link.code), count: MINUTES, url: link.openUrl })
        : link.kind === 'app'
          ? t('telegram.bot:sign_in.app', { url: link.url })
          : t('telegram.bot:sign_in.link', { count: MINUTES, url: link.url });

/**
 * One-time sign-in links by Telegram: a direct message from the bot to the
 * Telegram account linked to the app user (`telegram_links`), while the bot
 * is running. The message holds the link and a note, never the email, in
 * the person's language.
 */
export function telegramSignInLinks(platform: {
    readonly telegram?: Pick<ChannelShape, 'status' | 'sendDirect'>;
    /** The bot's words, in the person's language. */
    readonly text: ServerTextShape;
    readonly workspace: { readonly telegram: Pick<LinksShape, 'linkFor'> };
}): SignInLinkSender {
    const linked = async (userId: string) => (await platform.workspace.telegram.linkFor(userId))?.telegramUserId;
    return {
        via: 'telegram',
        canDeliver: async (userId) => platform.telegram?.status === 'online' && !!(await linked(userId)),
        available: () => platform.telegram?.status === 'online',
        recipient: async (userId) => {
            const telegramUserId = await linked(userId);
            return telegramUserId ? String(telegramUserId) : null;
        },
        async deliver(userId, link) {
            const telegramUserId = await linked(userId);
            if (!telegramUserId || !platform.telegram) {
                throw new Error('This person has no linked Telegram.');
            }
            const t = botTFor(platform.text, { userId });
            await platform.telegram.sendDirect(telegramUserId, telegramSignInMessage(link, t));
        },
    };
}
