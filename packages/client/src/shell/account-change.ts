import { reloadWhenUp } from './chunk-reload';

/**
 * Another account signed in in this browser while this tab had a page open:
 * a sign-in link opened in another tab. The shell (App.tsx) takes the page
 * down and the tab loads its address again, so everything starts from
 * nothing: a page, a panel, a dialog, a plugin's page, and whatever the
 * tab kept in memory.
 *
 * Every change loads again, up to `ACCOUNT_LOADS` in a row: changes with
 * less than `STEADY_MS` between them. Should the answer to who is signed in
 * go back and forth, the shell then starts over without a load, as after a
 * sign-out in another tab, until one account has stayed for a while.
 */
export const ACCOUNT_LOADS_KEY = 'socio:account-loads';
export const ACCOUNT_LOADS = 3;
export const STEADY_MS = 60_000;

/**
 * Notes a change of account and loads the tab's address again (`go`).
 * False, with nothing loaded, after `ACCOUNT_LOADS` in a row, or where
 * storage is blocked: they can't be counted there.
 */
export function loadForAccount(go: () => void = reloadWhenUp, now = Date.now()): boolean {
    let count = 1;
    try {
        const [before = 0, at = 0] = (sessionStorage.getItem(ACCOUNT_LOADS_KEY) ?? '').split(' ').map(Number);
        if (now >= at && now - at < STEADY_MS) {
            count = before + 1;
        }
        // Noted past the limit too: it is the quiet since the last change that ends a row.
        sessionStorage.setItem(ACCOUNT_LOADS_KEY, `${count} ${now}`);
    } catch {
        return false;
    }
    if (count > ACCOUNT_LOADS) {
        return false;
    }
    go();
    return true;
}
