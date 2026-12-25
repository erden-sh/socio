// The Factory app's switches that are fixed at build time.

/**
 * The Socio workspace sign-in in front of the Factory app (onboarding O1–O6: Socio's add-workspace
 * screens, the plugin check and its stop screen; app.tsx). Off: the app signs in once, through
 * Cloudflare Access and pairing (sign-in.tsx), as before #470, and nothing of the Socio sign-in shows
 * or runs. A workspace a tester added on an earlier build stays on the phone, unread. On when the
 * app reads the factory through the plugin (socio-78 PR 6), which removes Access in the same change,
 * so a person never signs in twice (owner and lead, 2026-12-25).
 */
export const SOCIO_SIGN_IN = false;
