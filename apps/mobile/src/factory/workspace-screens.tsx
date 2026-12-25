import { type ReactNode, useEffect } from 'react';

import { useSessionState, useWorkspaceScope } from '../live';
import type { OpenPluginSession } from '../net/factory/plugin';

import { PluginConnectionProvider } from './plugin-connection';
import { admitWorkspace } from './plugin-gate';

// The open workspace's Factory screens (the root gate's `app`), for a workspace this build signed in to or one an
// earlier build kept. A session that is still good goes straight in, and the plugin check runs behind the screens
// (`admitWorkspace`), its stop drawn over them. A session past its expiry shows the lock screen (`locked`), whose
// Sign in opens the sign-in for this workspace. Behind the lock, nothing reads the Factory plugin and no plugin
// check runs. The workspace's own sync keeps going, as Socio's does while Expired (src/sync/session.ts), with
// authedFetch withholding the expired session cookie.

export function WorkspaceScreens({
    open,
    locked,
    children,
}: {
    readonly open: OpenPluginSession;
    readonly locked: ReactNode;
    readonly children: ReactNode;
}) {
    const scope = useWorkspaceScope();
    const session = useSessionState();
    useEffect(() => {
        if (session !== 'signed-in') {
            return undefined;
        }
        const stop = new AbortController();
        admitWorkspace(
            { request: scope.fetch, origin: scope.workspace.origin, open, workspace: scope.workspace.name },
            stop.signal,
        ).catch((error: unknown) => console.warn('[factory] the plugin check of this workspace failed', error));
        return () => stop.abort();
    }, [scope, session, open]);
    if (session === 'expired') {
        return locked;
    }
    return <PluginConnectionProvider>{children}</PluginConnectionProvider>;
}
