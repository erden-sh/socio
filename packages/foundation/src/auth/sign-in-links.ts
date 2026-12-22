/** One-time sign-in links last 15 minutes and work once. */
export const SIGN_IN_LINK_SECONDS = 15 * 60;

/**
 * A one-time way in that signs its holder in to one account, as a channel
 * (Telegram, email) carries it: a link (the web's "Send me a sign-in
 * link"; `kind` may be left out), or a code the Socio app asked for, typed
 * into the app on the device that asked, with the link domain's link that
 * fills it in there (CB-352).
 */
export type SignInLink =
    | { kind?: 'link'; url: string; expiresAt: Date }
    | { kind: 'code'; code: string; openUrl: string; expiresAt: Date }
    /** "Send me a link for the app": opens the workspace in the app; it signs nobody in. */
    | { kind: 'app'; url: string };
