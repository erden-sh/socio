import { dictionaryCacheOn, openCacheDb, type Store, workspaceKeyName, workspaceLayout } from '../data';
import { APP_NAMESPACES, BUNDLED } from '../i18n/bundled';
import { syncServerWords } from '../i18n/server-words';
import type { AuthedFetch } from '../net/authed-fetch';

import { appI18n, appLocale } from './locale';

// The open workspace's own words (src/i18n/server-words.ts), bound: its
// authedFetch, and its cache.db through `store.driver`, opened for each read
// or write and closed at once (never across a request), so Clear cache and a
// wipe, which close the driver's connections to the file, find none of ours
// held. A run starts as the scope opens and again when the language changes;
// one at a time. When the scope closes, the bundled words come back, so the
// next workspace's server starts from the build's.

export interface ServerWordsScope {
    readonly workspaceId: string;
    readonly fetch: AuthedFetch;
    readonly signal: AbortSignal;
}

export function followServerWords(store: Store, scope: ServerWordsScope): void {
    const { workspaceId, fetch, signal } = scope;
    const withCache = async <T>(task: (cache: ReturnType<typeof dictionaryCacheOn>) => Promise<T>): Promise<T> => {
        if (signal.aborted) {
            throw new Error('The workspace closed.');
        }
        const key = await store.keys.read(workspaceKeyName(workspaceId, 'cache'));
        if (key === null) {
            throw new Error(`Workspace ${workspaceId} has no cache key.`);
        }
        const { db } = await openCacheDb(store.driver, workspaceLayout(store.root, workspaceId).directory, key);
        try {
            return await task(dictionaryCacheOn(db));
        } finally {
            await db.close();
        }
    };
    let running = false;
    let again = false;
    const run = async () => {
        if (running) {
            again = true;
            return;
        }
        running = true;
        try {
            do {
                again = false;
                await syncServerWords({
                    locale: appLocale.get(),
                    namespaces: APP_NAMESPACES,
                    bundled: BUNDLED,
                    fetch,
                    withCache,
                    apply: (locale, ns, dictionary) => {
                        if (!signal.aborted) {
                            appI18n.setServerWords(locale, ns, dictionary);
                        }
                    },
                    signal,
                }).catch((error: unknown) => {
                    if (!signal.aborted) {
                        console.warn('[i18n] the workspace’s words were not read', error);
                    }
                });
            } while (again && !signal.aborted);
        } finally {
            running = false;
        }
    };
    const unsubscribe = appLocale.subscribe(() => void run());
    signal.addEventListener(
        'abort',
        () => {
            unsubscribe();
            appI18n.resetServerWords();
        },
        { once: true },
    );
    void run();
}
