import { reloadOnce, reloadWhenUp, type ReloadReason } from './chunk-reload';

/**
 * Another account signed in in this browser while this tab had a page open:
 * a sign-in link opened in another tab. The shell (App.tsx) takes the page
 * down and the tab loads its address again, so everything starts from
 * nothing, whatever was open: a page, a panel, a dialog, a plugin's page.
 *
 * At most once in five minutes. Should the answer to who is signed in go
 * back and forth, the shell starts over without a load, as it does after a
 * sign-out in another tab.
 */
export const ACCOUNT_RELOAD: ReloadReason = { key: 'socio:account-reload-at', windowMs: 5 * 60_000 };

/** Loads the tab's address again for the account signed in now; false when it already did a short while ago. */
export const loadForAccount = (go: () => void = reloadWhenUp) => reloadOnce(go, undefined, Date.now(), ACCOUNT_RELOAD);
