import { createContext, useContext } from 'react';

import { useTranslation } from '@socio/i18n/react';

import code from './start-check.js?raw';

declare global {
    interface Window {
        /** Set by start-check.js: the app's own code runs now. */
        __socioStarted?: () => void;
        /** Set by start-check.js: whether something was typed since the page loaded. */
        __socioTyped?: () => boolean;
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
