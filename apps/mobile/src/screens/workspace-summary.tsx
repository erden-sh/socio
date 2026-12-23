import { useEffect } from 'react';

import { useCollections, useHasWorkspaceScope, useLiveQuery, useWorkspaceScope } from '../live';
import { keepSummary } from '../platform/active-scope';
import { keepAppLockPolicy } from '../platform/app-lock';
import { setPushBadge } from '../platform/push';
import { refreshWorkspaceLogo } from '../platform/workspace-logo';
import { badgeCount } from '../push/badge';
import { workspaceSummary } from '../shell/account';
import { chatList } from '../shell/chat-list';
import { chatsQuery, shellQuery, shellRows, sociosQuery } from '../shell/queries';

// The registry's summary of the open workspace: its name and its
// unread, kept as they change, so the switcher shows them for a workspace that
// isn't open, and the app icon's badge. It draws nothing, and waits for
// the state row, which holds the name and says whether rooms are on. The
// row's settings also say the branding in force: its logo is taken again as
// the scope opens and whenever it changes (CB-574, platform/workspace-logo.ts),
// and the app lock policy in force (`appPolicy.appLock`), kept in the registry
// for the app lock (platform/app-lock.ts); a server without it keeps what the
// manifest said at sign-in.

export function WorkspaceSummary() {
    return useHasWorkspaceScope() ? <Summary /> : null;
}

function Summary() {
    const scope = useWorkspaceScope();
    const collections = useCollections();
    const { data: shell } = useLiveQuery({ query: shellQuery(collections) });
    const { data: dots } = useLiveQuery({ query: sociosQuery(collections) });
    const { data: chats } = useLiveQuery({ query: chatsQuery(collections) });
    const { data: approvals } = useLiveQuery({ query: (q) => q.from({ approval: collections.approvals }) });
    const { state } = shellRows(shell);
    const rows = state === null ? null : chatList(chats, dots, state);
    const summary = state === null || rows === null ? null : workspaceSummary(state, rows, scope.workspace);
    // The app icon's badge: this workspace's approvals waiting and rooms' unread, set as each pull lands.
    const badge = rows === null ? null : badgeCount(approvals, rows);
    const id = scope.workspace.id;
    // Undefined until the state row is in, or from a server whose rows don't carry branding: nothing to refresh.
    const logo = state === null ? undefined : state.settings.branding?.logo;
    const appLockRequired = state?.settings.appPolicy?.appLock;
    const name = summary?.name;
    const unread = summary?.unread;
    useEffect(() => {
        if (unread !== undefined) {
            keepSummary(id, { name, unread }).catch((error: unknown) =>
                console.warn('[switcher] summary not kept', error),
            );
        }
    }, [id, name, unread]);
    useEffect(() => {
        if (typeof appLockRequired === 'boolean') {
            keepAppLockPolicy(id, appLockRequired).catch((error: unknown) =>
                console.warn('[app-lock] policy not kept', error),
            );
        }
    }, [id, appLockRequired]);
    useEffect(() => {
        if (logo !== undefined) {
            void refreshWorkspaceLogo(scope, logo);
        }
    }, [scope, logo]);
    useEffect(() => {
        if (badge !== null) {
            setPushBadge(badge);
        }
    }, [badge]);
    return null;
}
