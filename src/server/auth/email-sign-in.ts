import { SIGN_IN_LINK_SECONDS, type SignInLink } from '@socio/foundation/auth/sign-in-links';

import type { AccountMail, RenderedMail } from './account-mail.js';
import type { SignInLinkSender } from './contract.js';
import type { Mailer } from './mailer.js';

const MINUTES = Math.round(SIGN_IN_LINK_SECONDS / 60);

/** A sign-in link or code as the email that carries it. */
export function signInLinkMail(link: SignInLink): AccountMail {
    return link.kind === 'code'
        ? { kind: 'signInCode', code: link.code, openUrl: link.openUrl, minutes: MINUTES }
        : link.kind === 'app'
          ? { kind: 'appLink', url: link.url }
          : { kind: 'signInLink', url: link.url, minutes: MINUTES };
}

/**
 * Sign-in links and codes by email (CB-352): over the account mailer,
 * to the account's own address. The message holds the link or the code and
 * nothing else about the person, in the person's language (`render`, which
 * looks it up only here, when the email goes out). Whether email links are
 * on is the access policy's `emailLinks`, which the provider checks before
 * choosing this.
 */
export function emailSignInLinks(
    mailer: Mailer,
    /** The account behind an app user: its address, and whether it can sign in. */
    accountOf: (userId: string) => { email: string; deactivated: boolean } | undefined,
    /** The email in this app user's language. */
    render: (userId: string, mail: AccountMail) => RenderedMail,
): SignInLinkSender {
    const address = (userId: string) => {
        const account = accountOf(userId);
        return account && !account.deactivated && account.email ? account.email.toLowerCase() : null;
    };
    return {
        via: 'email',
        canDeliver: (userId) => !!address(userId),
        recipient: (userId) => address(userId),
        async deliver(userId, link) {
            const to = address(userId);
            if (!to) {
                throw new Error('This account has no address to send to.');
            }
            await mailer.send({ to, ...render(userId, signInLinkMail(link)) });
        },
    };
}
