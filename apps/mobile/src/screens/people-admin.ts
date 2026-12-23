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
    return useShellAuthorization().admin;
}

/**
 * The shell's word on the person: whether they are an admin, and the workspace row that says so,
 * whose identity changes only when an answer from the server changes it (TanStack DB keeps an
 * unchanged row as it was): what lifts a People denial (`authorize`).
 */
export function useShellAuthorization(): { readonly admin: boolean; readonly authorization: unknown } {
    const collections = useCollections();
    const { data: shell } = useLiveQuery({ query: shellQuery(collections) });
    const workspace = shellRows(shell).workspace;
    return { admin: isAdmin(workspace?.user), authorization: workspace };
}

/**
 * Reads the roster as a People screen shows, telling the store of the shell's authorization
 * first: after a denial, a read goes again only once the shell's row has changed.
 */
export function useRosterRead(store: PeopleAdmin): boolean {
    const { admin, authorization } = useShellAuthorization();
    useEffect(() => {
        if (admin) {
            void store.load();
        }
    }, [store, admin]);
    // Only a lifted denial reads again here, and a denial takes a server's 403: never a loop.
    useEffect(() => {
        if (admin && store.authorize(authorization)) {
            void store.load();
        }
    }, [store, admin, authorization]);
    return admin;
}
