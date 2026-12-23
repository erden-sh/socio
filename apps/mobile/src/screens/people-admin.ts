import { useEffect, useSyncExternalStore } from 'react';

import { isAdmin } from '@socio/shared/roles';

import { useCollections, useLiveQuery, useWorkspaceScope } from '../live';
import { network } from '../platform/network';
import { shellQuery, shellRows } from '../shell/queries';
import { createPeopleAdmin, type PeopleAdmin } from '../sync/people-admin';
import { WORKSPACE_SNAPSHOT } from '../sync/shell';

// An admin's People store (src/sync/people-admin.ts), one per open workspace scope, in memory
// only: the People list and a person's page share it, so an action on one shows on the other,
// and it goes with the scope (a switch, a sign-out). Whether the person is an admin is the
// shell's workspace user (shared's `isAdmin`, the server's `requireAdmin` rule).

type Scope = ReturnType<typeof useWorkspaceScope>;

const stores = new WeakMap<Scope, PeopleAdmin>();

const warn = (error: unknown) => console.warn('[people] an admin’s action', error instanceof Error ? error.name : '');

function storeFor(scope: Scope): PeopleAdmin {
    let store = stores.get(scope);
    if (store === undefined) {
        store = createPeopleAdmin({
            fetch: scope.fetch,
            online: async () => {
                if (scope.scheduler.status().reconnecting) {
                    return false;
                }
                try {
                    return (await network.current()).connected;
                } catch {
                    return null;
                }
            },
            refreshShell: () => scope.scheduler.poke([WORKSPACE_SNAPSHOT.id]),
            onError: warn,
        });
        stores.set(scope, store);
    }
    return store;
}

/** The scope's People store, re-rendering on each change. */
export function usePeopleAdmin(): PeopleAdmin {
    const scope = useWorkspaceScope();
    const store = storeFor(scope);
    useSyncExternalStore(store.subscribe, () => store.roster());
    useSyncExternalStore(store.subscribe, () => store.busy());
    return store;
}

/** Whether the shell says the person is a workspace admin now. */
export function useWorkspaceAdmin(): boolean {
    const collections = useCollections();
    const { data: shell } = useLiveQuery({ query: shellQuery(collections) });
    return isAdmin(shellRows(shell).workspace?.user);
}

/** Reads the roster as a People screen shows, and again once the shell says admin again. */
export function useRosterRead(store: PeopleAdmin, admin: boolean) {
    useEffect(() => {
        if (admin) {
            void store.load();
        }
    }, [store, admin]);
}
