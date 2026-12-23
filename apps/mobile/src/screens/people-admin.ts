import { useEffect, useSyncExternalStore } from 'react';

import { isAdmin } from '@socio/shared/roles';

import { useCollections, useLiveQuery, useWorkspaceScope } from '../live';
import { network } from '../platform/network';
import { shellQuery, shellRows } from '../shell/queries';
import { createPeopleAdmin, schedulerShellAnswers, type PeopleAdmin } from '../sync/people-admin';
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
            shellAnswers: schedulerShellAnswers(scope.scheduler),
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

/**
 * Reads the roster as a People screen shows. After a denial, it reads again once a shell pull
 * begun after it has answered and the shell still says admin (`liftable`, then `authorize`).
 */
export function useRosterRead(store: PeopleAdmin): boolean {
    const admin = useWorkspaceAdmin();
    const liftable = useSyncExternalStore(store.subscribe, () => store.liftable());
    useEffect(() => {
        if (admin) {
            void store.load();
        }
    }, [store, admin]);
    // Only an answer since the denial lifts it, and a denial takes a server's 403: never a loop.
    useEffect(() => {
        if (admin && liftable && store.authorize()) {
            void store.load();
        }
    }, [store, admin, liftable]);
    return admin;
}
