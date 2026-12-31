import { createContext, useContext } from 'react';

import { useTranslation } from '@socio/i18n/react';

import code from './start-check.js?raw';

declare global {
    interface Window {
        /** Set by start-check.js: the app's own code runs now. */
        __socioStarted?: () => void;
        /** Set by start-check.js: how long the page still counts as being left, in ms; 0 when it stays. */
        __socioLeaving?: () => number;
        /** Set by start-check.js: does `work` now, or once a page that was being left is still here. */
        __socioWhenStaying?: (work: () => void) => void;
    }
}

/**
 * This response's CSP nonce, on the server only (entry.server.tsx). React
 * Router hands it to its own scripts, but not to ours.
 */
export const ServerNonce = createContext<string | undefined>(undefined);

/**
 * Notices a page whose own code never came (analytics-107): the browser asks
 * for a lost script once more, and when that fails too, on a phone or as the
 * Wi-Fi changes, the page shows its text and nothing on it works. The app's
 * reload (chunk-reload.ts) is part of what is missing then, so this check is
 * in the page itself, first in its head, where no other file can hold it up.
 *
 * The one rule: it reloads at most once, only when a script has failed, the
 * server answers within 5 s and nothing was typed. In every other case it says so with
 * a button, and takes that back when the app starts after all. "Once" is
 * chunk-reload.ts's own mark (`CHUNK_RELOAD_KEY`, 30 s, one tab), so the two
 * never take turns.
 *
 * A page that is being left loses the files still under way, and in Firefox and
 * Safari hears of it, while a reload would cancel the leaving: the person lands
 * on the old page again (socio-269). So for every reload here, the app's
 * (chunk-reload.ts) and React Router's own, a lost file doesn't count for 10 s
 * after `beforeunload`; if the page is still here then, it counts again.
 * chunk-reload.ts stops React Router's through the Navigation API, where the
 * browser has it.
 *
 * Safari needs two things more. It doesn't say when the app's first script is
 * lost, only that its preload was: with one lost, a page that hasn't started 3 s
 * after it loaded counts as failed too. And it remembers a lost file through a
 * reload, so the lost ones are fetched again first.
 *
 * Both leave a `[start-check]` line in the console, for whoever looks into it
 * (the smoke test does).
 *
 * The sentence goes above the page and pushes it down. The page's `transform`
 * keeps its fixed parts (the sidebar) below it too, instead of on top of it.
 */
export function StartCheck({ nonce }: { nonce: string | undefined }) {
    const { t, i18n } = useTranslation('common');
    const serverNonce = useContext(ServerNonce);
    // An error page can come without the dictionaries: the script has English.
    const words = (key: 'startFailed.message' | 'startFailed.typed' | 'startFailed.button') =>
        i18n.exists(`common:${key}`) ? t(key, { product: t('product') }) : undefined;
    return (
        <script
            nonce={serverNonce ?? nonce}
            data-message={words('startFailed.message')}
            data-typed={words('startFailed.typed')}
            data-button={words('startFailed.button')}
            dangerouslySetInnerHTML={{ __html: code }}
        />
    );
}
