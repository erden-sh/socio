import { localeDir } from '@socio/i18n/registry';
import { formatCode, type SocialProvider } from '@socio/shared/device-sign-in';

import type { ServerKey, ServerTextShape, TextFormat, TextValues } from '../i18n/contract.js';

/**
 * The account email the server sends (sign-in links and codes, password
 * links, address checks, Google and Apple notices), as what it says, not
 * its words: `renderAccountMail` writes it in the recipient's language
 * (the `emails` namespace). Each holds the link or the code and nothing
 * else about the person.
 */
export type AccountMail =
    /** A one-time sign-in link (the web's "Send me a sign-in link", or an admin's). */
    | { kind: 'signInLink'; url: string; minutes: number }
    /** A sign-in code the Socio app asked for, and the link that fills it in there. */
    | { kind: 'signInCode'; code: string; openUrl: string; minutes: number }
    /** "Send me a link for the app": opens the workspace in the app; it signs nobody in. */
    | { kind: 'appLink'; url: string }
    /** "Forgot your password?": the link works for an hour. */
    | { kind: 'passwordReset'; url: string }
    /** Confirming the address after signing up. */
    | { kind: 'verifyEmail'; url: string }
    /** An admin's invitation or password link: it works for three days. */
    | { kind: 'invite'; url: string }
    /** Google or Apple sign-in was added automatically, by the verified email. */
    | { kind: 'socialLinked'; provider: SocialProvider; origin: string }
    /** The code that adds Google or Apple sign-in to the account. */
    | { kind: 'socialCode'; provider: SocialProvider; origin: string; code: string; minutes: number };

/** An email's parts: the subject and the plain text as they are, the HTML escaped. */
export interface RenderedMail {
    readonly subject: string;
    readonly text: string;
    readonly html: string;
}

/** A paragraph of words, a link on its own line, or a code to type. */
type Block =
    | { readonly say: ServerKey; readonly values?: TextValues }
    | { readonly link: string }
    | { readonly code: string };

const PROVIDERS: Record<SocialProvider, string> = { google: 'Google', apple: 'Apple' };

/** A Google or Apple code, `123456`, as `123 456`. */
const grouped = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;

function layout(mail: AccountMail): { subject: ServerKey; values?: TextValues; blocks: Block[] } {
    switch (mail.kind) {
        case 'signInLink':
            return {
                subject: 'emails:signInLink.subject',
                blocks: [{ say: 'emails:signInLink.body', values: { count: mail.minutes } }, { link: mail.url }],
            };
        case 'signInCode':
            return {
                subject: 'emails:signInCode.subject',
                blocks: [
                    { say: 'emails:signInCode.intro', values: { code: formatCode(mail.code) } },
                    { say: 'emails:signInCode.use', values: { count: mail.minutes } },
                    { say: 'emails:signInCode.open' },
                    { link: mail.openUrl },
                ],
            };
        case 'appLink':
            return { subject: 'emails:appLink.subject', blocks: [{ say: 'emails:appLink.body' }, { link: mail.url }] };
        case 'passwordReset':
            return {
                subject: 'emails:passwordReset.subject',
                blocks: [
                    { say: 'emails:passwordReset.body' },
                    { link: mail.url },
                    { say: 'emails:passwordReset.ignore' },
                ],
            };
        case 'verifyEmail':
            return {
                subject: 'emails:verifyEmail.subject',
                blocks: [{ say: 'emails:verifyEmail.body' }, { link: mail.url }],
            };
        case 'invite':
            return { subject: 'emails:invite.subject', blocks: [{ say: 'emails:invite.body' }, { link: mail.url }] };
        case 'socialLinked': {
            const values = { provider: PROVIDERS[mail.provider], origin: mail.origin };
            return {
                subject: 'emails:socialLinked.subject',
                values,
                blocks: [
                    { say: 'emails:socialLinked.added', values },
                    { say: 'emails:socialLinked.why', values },
                    { say: 'emails:socialLinked.remove' },
                    { link: `${mail.origin}/settings/account#sign-in-methods` },
                    { say: 'emails:socialLinked.contact' },
                ],
            };
        }
        case 'socialCode': {
            const values = { provider: PROVIDERS[mail.provider], origin: mail.origin };
            return {
                subject: 'emails:socialCode.subject',
                values,
                blocks: [
                    { say: 'emails:socialCode.enter', values },
                    { code: grouped(mail.code) },
                    { say: 'emails:socialCode.expires', values: { count: mail.minutes } },
                ],
            };
        }
    }
}

const escapeHtml = (value: string) =>
    value
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');

/**
 * `mail` in `locale`: the subject and plain text with every value as it is
 * (nothing parses them as markup), and an HTML part with every value
 * escaped (links' addresses too). Paragraphs are a blank line apart in the
 * text; a link or code stands on its own line.
 */
export function renderAccountMail(text: Pick<ServerTextShape, 't'>, locale: string, mail: AccountMail): RenderedMail {
    const { subject, values, blocks } = layout(mail);
    const words = (block: { say: ServerKey; values?: TextValues }, format: TextFormat) =>
        text.t(locale, block.say, block.values, format);
    const plain = blocks.map((block) =>
        'say' in block ? words(block, 'plain') : 'link' in block ? block.link : block.code,
    );
    const html = blocks.map((block) => {
        if ('say' in block) {
            return `<p>${words(block, 'html')}</p>`;
        }
        if ('link' in block) {
            const href = escapeHtml(block.link);
            return `<p><a href="${href}">${href}</a></p>`;
        }
        return `<p style="font-size:1.5em;font-weight:bold;letter-spacing:0.1em">${escapeHtml(block.code)}</p>`;
    });
    return {
        subject: text.t(locale, subject, values, 'plain'),
        text: plain.join('\n\n'),
        html: `<!doctype html>\n<html lang="${escapeHtml(locale)}" dir="${localeDir(locale)}"><body>\n${html.join('\n')}\n</body></html>\n`,
    };
}
