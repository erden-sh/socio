import type { Store } from '../data';
import { followServerWords, type ServerWordsFollow } from '../i18n/follow-server-words';
import type { AuthedFetch } from '../net/authed-fetch';

import { appI18n, appLocale } from './locale';

// The open workspace's own words (src/i18n/follow-server-words.ts), bound to
// the app's language and its i18next instance. active-scope.ts starts it as a
// scope opens and makes the scope's dispose wait for `closed()`.

export function followWorkspaceWords(
    store: Store,
    scope: { readonly workspaceId: string; readonly fetch: AuthedFetch; readonly signal: AbortSignal },
): ServerWordsFollow {
    return followServerWords({
        store,
        ...scope,
        locale: appLocale,
        words: appI18n,
        onError: (error) => console.warn('[i18n] the workspace’s words were not read', error),
    });
}
