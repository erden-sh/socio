import { type ReactNode, useEffect, useMemo } from 'react';

import { useWorkspaceScope } from '../live/scope-context';
import { createPluginSession } from '../net/factory/plugin-session';
import { createPluginConnection } from '../net/factory/plugin-transport';
import { appFetch } from '../platform/fetch';
import { APP_USER_AGENT } from '../platform/user-agent';

import { ConnectionProvider } from './connection';
import { forgetReplies } from './reply-memory';

// The screens' connection when the app signs in with the Socio workspace (SOCIO_SIGN_IN, socio-78 PR 6): the open
// workspace's Factory plugin, opened with the scope's session (net/factory/plugin-session.ts) and read through
// /api/app (plugin-transport.ts). One per open scope, bound to its signal: a switch or a sign-out closes the scope,
// which stops every plugin request and the change poll and keeps no launch still out, and remounts this with the
// next scope, so no plugin session outlives its workspace's.

export function PluginConnectionProvider({ children }: { readonly children: ReactNode }) {
    const scope = useWorkspaceScope();
    const connection = useMemo(
        () =>
            createPluginConnection({
                session: createPluginSession({
                    request: scope.fetch,
                    workspaceOrigin: scope.workspace.origin,
                    fetch: appFetch,
                    userAgent: APP_USER_AGENT,
                    signal: scope.signal,
                }),
                signal: scope.signal,
            }),
        [scope],
    );
    // The replies this phone sent are this sign-in's alone: they go with its connection.
    useEffect(() => () => forgetReplies(), [scope]);
    return <ConnectionProvider value={connection}>{children}</ConnectionProvider>;
}
