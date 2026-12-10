import { useSyncExternalStore } from 'react';

import { factoryDataFor, type FactoryData } from '../net/factory/factory-data';
import { createResource, type Resource, type ResourceState } from '../net/factory/resource';
import type { BrokerConnection } from '../net/factory/waiting';

// The React side of the factory data client (src/net/factory/factory-data.ts): a screen watches one
// resource while it is mounted, and every screen of a connection shares it.

/** What a screen shows before there is a connection: loading, and nothing is read. */
const NOTHING = createResource<never>({
    load: () => new Promise<never>(() => {}),
    refreshMs: 2_147_483_647,
    relevant: null,
});

/** Watches one resource of the connection's data client; `refresh` reads it now. */
export function useFactoryResource<K extends keyof FactoryData>(
    connection: BrokerConnection | null,
    key: K,
): {
    readonly state: ResourceState<FactoryData[K] extends Resource<infer T> ? T : never>;
    readonly refresh: () => Promise<void>;
} {
    const resource = (connection === null ? NOTHING : factoryDataFor(connection)[key]) as Resource<
        FactoryData[K] extends Resource<infer T> ? T : never
    >;
    const state = useSyncExternalStore(resource.subscribe, resource.get);
    return { state, refresh: resource.refresh };
}
