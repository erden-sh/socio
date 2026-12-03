import type { Dictionary } from '@socio/i18n/keys';

import {
    dictionaryCacheOn,
    type DictionaryCache,
    openCacheDb,
    type Store,
    workspaceKeyName,
    workspaceLayout,
} from '../data';
import type { AuthedFetch } from '../net/authed-fetch';

import { APP_NAMESPACES, BUNDLED } from './bundled';
import { syncServerWords } from './server-words';

// The open workspace's own words (server-words.ts) for as long as its scope is
// open: a run as it opens and again on each change of language, one at a time.
// cache.db is opened for each read or write and closed at once (never across
// a request), and never once the scope's signal is aborted: the signal is
// checked again after each step that waits (the key's read, the open), since
// the workspace may be closing for a wipe meanwhile, and an open after the
// wipe would make its folder again. `closed()` resolves once nothing of a run
// is left; the scope's dispose waits for it (src/platform/active-scope.ts), so
// a wipe or Clear cache, which come after the dispose, find no run of ours.
// When the scope closes, the bundled words come back, so the next workspace's
// server starts from the build's. No React Native: tests/i18n runs it under Node.

type Bundled = Readonly<Record<string, Readonly<Record<string, Dictionary | undefined>>>>;

export interface ServerWordsFollowDeps {
    readonly store: Pick<Store, 'root' | 'driver' | 'keys'>;
    readonly workspaceId: string;
    /** The scope's authedFetch. */
    readonly fetch: AuthedFetch;
    /** The scope's: aborted as it disposes. */
    readonly signal: AbortSignal;
    /** The app's language (app-locale.ts). */
    readonly locale: { get(): string; subscribe(listener: () => void): () => void };
    /** The app's i18next instance's server words (instance.ts). */
    readonly words: {
        setServerWords(locale: string, ns: string, dictionary: Dictionary | null): void;
        resetServerWords(): void;
    };
    readonly onError?: (error: unknown) => void;
    readonly namespaces?: readonly string[];
    readonly bundled?: Bundled;
}

export interface ServerWordsFollow {
    /** Resolves once no run is left (none starts after the signal is aborted). */
    closed(): Promise<void>;
}

class ScopeClosedError extends Error {
    constructor() {
        super('The workspace closed.');
        this.name = 'ScopeClosedError';
    }
}

export function followServerWords(deps: ServerWordsFollowDeps): ServerWordsFollow {
    const { store, workspaceId, fetch, signal, locale, words, onError = () => {} } = deps;
    const namespaces = deps.namespaces ?? APP_NAMESPACES;
    const bundled = deps.bundled ?? BUNDLED;
    const closing = () => {
        if (signal.aborted) {
            throw new ScopeClosedError();
        }
    };
    const withCache = async <T>(task: (cache: DictionaryCache) => Promise<T>): Promise<T> => {
        closing();
        const key = await store.keys.read(workspaceKeyName(workspaceId, 'cache'));
        closing();
        if (key === null) {
            throw new Error(`Workspace ${workspaceId} has no cache key.`);
        }
        const { db } = await openCacheDb(store.driver, workspaceLayout(store.root, workspaceId).directory, key);
        try {
            closing();
            return await task(dictionaryCacheOn(db));
        } finally {
            await db.close();
        }
    };

    let running: Promise<void> | null = null;
    let again = false;
    const loop = async () => {
        do {
            again = false;
            try {
                await syncServerWords({
                    locale: locale.get(),
                    namespaces,
                    bundled,
                    fetch,
                    withCache,
                    apply: (tag, ns, dictionary) => {
                        if (!signal.aborted) {
                            words.setServerWords(tag, ns, dictionary);
                        }
                    },
                    signal,
                });
            } catch (error) {
                if (!signal.aborted) {
                    onError(error);
                }
            }
        } while (again && !signal.aborted);
    };
    const run = () => {
        if (signal.aborted) {
            return;
        }
        if (running !== null) {
            again = true;
            return;
        }
        running = loop().finally(() => {
            running = null;
        });
    };

    const unsubscribe = locale.subscribe(run);
    signal.addEventListener(
        'abort',
        () => {
            unsubscribe();
            words.resetServerWords();
        },
        { once: true },
    );
    run();
    return {
        closed: async () => {
            while (running !== null) {
                await running;
            }
        },
    };
}
