import { type ReactNode, useEffect, useMemo } from 'react';

import { useWorkspaceScope } from '../live/scope-context';
import { notifyReady } from '../net/factory/notify-ready';
import { bind, createPluginSession } from '../net/factory/plugin-session';
import { createPluginConnection } from '../net/factory/plugin-transport';
import { appFetch } from '../platform/fetch';
import { onPushSubscribed } from '../platform/push';
import { APP_USER_AGENT } from '../platform/user-agent';

import { ConnectionProvider } from './connection';
import { forgetReplies } from './reply-memory';

// The screens' connection, as the app signs in with the Socio workspace (socio-78 PR 6): the open
// workspace's Factory plugin, opened with the scope's session (net/factory/plugin-session.ts) and read through
// /api/app (plugin-transport.ts). It lives as long as this provider and its scope, whichever ends first: a switch,
// a sign-out, a wipe or the lock (an expired session unmounts this while the scope stays) stops every plugin request,
// the change poll and any launch still out, so nothing the screens started goes on with a connection nobody shows.
// The replies this phone sent (reply-memory.ts) go with it, and one whose send was still out can't come back.
// When this workspace's push subscription is made or made again, it tells the plugin the phone can get notices
// (notify-ready.ts), so the needs-you items still open reach it; silently, whatever the plugin answers.

export function PluginConnectionProvider({ children }: { readonly children: ReactNode }) {
    const scope = useWorkspaceScope();
    // The app has no StrictMode, so this provider's effect cleanup runs once, when it unmounts or the scope changes.
    const life = useMemo(() => {
        const stop = new AbortController();
        const bound = bind([scope.signal, stop.signal], null);
        return { stop, bound };
    }, [scope]);
    const connection = useMemo(
        () =>
            createPluginConnection({
                session: createPluginSession({
                    request: scope.fetch,
                    workspaceOrigin: scope.workspace.origin,
                    fetch: appFetch,
                    userAgent: APP_USER_AGENT,
                    signal: life.bound.signal,
                }),
                signal: life.bound.signal,
            }),
        [scope, life],
    );
    useEffect(
        () =>
            onPushSubscribed((workspaceId) => {
                if (workspaceId === scope.workspace.id) {
                    void notifyReady(connection, life.bound.signal);
                }
            }),
        [scope, connection, life],
    );
    useEffect(
        () => () => {
            life.stop.abort();
            life.bound.release();
            forgetReplies();
        },
        [life],
    );
    return <ConnectionProvider value={connection}>{children}</ConnectionProvider>;
}
