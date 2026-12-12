import { useEffect, useMemo, useSyncExternalStore } from 'react';

import { factoryDataFor, type FactoryData } from '../net/factory/factory-data';
import { createNameBook, type NameBook, type Names } from '../net/factory/names';
import type { Resource, ResourceState } from '../net/factory/resource';
import type { BrokerConnection } from '../net/factory/waiting';

// The React side of the factory data client (src/net/factory/factory-data.ts): a screen watches one
// resource while it is mounted, and every screen of a connection shares it.

const LOADING = { kind: 'loading' } as const;

/** What a screen shows before there is a connection: loading; nothing is read, and a refresh settles at once. */
export const NOTHING: Resource<never> = {
    get: () => LOADING,
    subscribe: () => () => {},
    refresh: () => Promise.resolve(),
};

/**
 * Watches one resource of the connection's data client; `refresh` reads it now. With `active: false`
 * it stops watching (so it stops reading, once no other screen watches) and keeps the last answer: a
 * tab's screen stays mounted when another tab shows, so a heavy read is tied to its focus instead.
 */
export function useFactoryResource<K extends keyof FactoryData>(
    connection: BrokerConnection | null,
    key: K,
    options: { readonly active?: boolean } = {},
): {
    readonly state: ResourceState<FactoryData[K] extends Resource<infer T> ? T : never>;
    readonly refresh: () => Promise<void>;
} {
    const resource = (connection === null ? NOTHING : factoryDataFor(connection)[key]) as Resource<
        FactoryData[K] extends Resource<infer T> ? T : never
    >;
    const state = useSyncExternalStore(options.active === false ? NOTHING.subscribe : resource.subscribe, resource.get);
    return { state, refresh: resource.refresh };
}

/** The names before there is a connection: none, so every id reads as its kind. */
const NO_NAMES = createNameBook();

/** The resources whose answers carry names (`LEARN` in factory-data.ts). */
export type NameSource = 'waiting' | 'work' | 'sessions' | 'machines';

/**
 * The connection's name book, drawn again as it learns. `sources` are watched while the screen is
 * mounted, so the names of the ids it shows get learned (Accounts' parked tasks come from Work).
 */
export function useNames(connection: BrokerConnection | null, sources: readonly NameSource[] = []): Names {
    const book: NameBook = connection === null ? NO_NAMES : factoryDataFor(connection).names;
    const version = useSyncExternalStore(book.subscribe, book.version);
    const watched = sources.join(',');
    useEffect(() => {
        if (connection === null || watched === '') {
            return;
        }
        const data = factoryDataFor(connection);
        const stops = (watched.split(',') as NameSource[]).map((source) => data[source].subscribe(() => {}));
        return () => {
            for (const stop of stops) {
                stop();
            }
        };
    }, [connection, watched]);
    // A new object per version: the book itself never changes identity, so a memoized child given it
    // would keep the names it first drew.
    return useMemo(() => book.at(version), [book, version]);
}
