import { MODULE_IDS } from '@socio/shared/modules';

import type { MenuAction } from '../chat/long-press';
import { joinPath, workspaceLayout } from '../data/layout';
import { LOGO_FILE } from '../data/logo';
import type { WorkspaceRow } from '../data/registry';
import { type Line, settings, shell as line, type Words } from '../i18n/words';

import { HELP_HREF, switcherRows } from './account';

// The workspace drawer's rows (Slack's): every ready workspace on
// the phone, in the person's order (account.ts `switcherOrder`; CB-590), each with its logo (the staged file the registry
// names, else the bundled mascot), name, host, unread and whether it is the
// open one; a state the person must know (signed out, locked, didn't open), or
// its queue waiting to send while another workspace is open, is said under the
// host. Then Add a workspace, Settings and Help, the web's help center in the
// in-app browser while the app has no help of its own. No React Native,
// so tests/shell runs it under Node.
//
// A long-press on a row (CB-573, the owner: "long press a workspace on the list
// to expose a context menu with actions") opens the system's menu: the open
// workspace's Settings, then Remove from this device, which asks first and then
// signs out of that workspace on the phone, as the account sheet's Sign out
// does (platform/sign-out.ts). The same actions are the row's accessibility
// actions. Settings has the open workspace's Remove from this device too, so
// it is there without the gesture.
//
// The order is the person's (CB-590, the owner: "Allow the user to reorder
// server items in the sidebar list"). The long-press menu's Reorder
// workspaces turns the list into an edit mode, as iOS's own lists (Mail's
// mailboxes, Reminders' lists) and Android's (Material's drag handle) do: each
// row gets a handle on its trailing side that drags it to its new place,
// and Done ends it. Long-press then drag would fight the context menu, which
// owns the long-press on both platforms. The new order is kept in the registry
// as each drag lands (`setOrder`); a workspace added later goes at the end. A
// screen reader moves a row with its Move up and Move down actions.
//
// Its words are keys of `app.shell` (words.ts), the frame's, which the drawer
// panel says; names and hosts are data.

export interface DrawerWorkspace {
    readonly id: string;
    readonly name: string;
    /** The origin's host (and port). */
    readonly host: string;
    /** The logo's path on the phone, or null for the bundled mascot. */
    readonly logoPath: string | null;
    /** `3`, or `99+`; null with no unread. */
    readonly unreadLabel: string | null;
    /** The open workspace: highlighted, and tapping it only closes the drawer. */
    readonly active: boolean;
    /** Signed out, Locked or Didn’t open; else Waiting to send while its outbox holds rows; null while it is fine. */
    readonly notice: Words | null;
    readonly testID: string;
    /** What a screen reader says for it, its parts joined by ", ". */
    readonly label: readonly Line[];
}

/** A drawer row's notice for each switcher badge that says one (account.ts `switcherRows`). */
const NOTICES = {
    ended: line('drawer.notice.ended'),
    locked: line('drawer.notice.locked'),
    failed: line('drawer.notice.failed'),
} as const;
const WAITING = line('drawer.notice.waiting');

type Source = Pick<
    WorkspaceRow,
    | 'id'
    | 'origin'
    | 'state'
    | 'name'
    | 'logo'
    | 'personName'
    | 'personEmail'
    | 'lastUsed'
    | 'endedAt'
    | 'leaseLockedAt'
    | 'unread'
    | 'waiting'
    | 'position'
>;

/** Where workspace `id`'s logo is on the phone, or null for the bundled mascot (none, or a name that isn't one). */
export const workspaceLogoPath = (root: string, id: string, logo: string | null): string | null =>
    logo !== null && LOGO_FILE.test(logo) ? joinPath(workspaceLayout(root, id).directory, logo) : null;

/** The drawer's workspaces from the registry's rows; `root` is the app's document directory. */
export function drawerWorkspaces(
    rows: readonly Source[],
    openId: string | null,
    root: string,
    { failed = false }: { failed?: boolean } = {},
): DrawerWorkspace[] {
    const logos = new Map(rows.map((row) => [row.id, row.logo]));
    return switcherRows(rows, openId, { failed }).map((row) => {
        const logo = logos.get(row.id) ?? null;
        const notice =
            row.badge === 'open' || row.badge === 'signed-in'
                ? row.waitingLabel === null
                    ? null
                    : WAITING
                : NOTICES[row.badge];
        return {
            id: row.id,
            name: row.name,
            host: row.host,
            logoPath: workspaceLogoPath(root, row.id, logo),
            unreadLabel: row.unreadLabel,
            active: row.open,
            notice,
            testID: `drawer-workspace-${row.host}`,
            label: [
                row.name,
                row.host,
                row.open ? line('drawer.current') : null,
                notice,
                row.unread === null ? null : line('drawer.unread', { count: row.unread }),
            ].filter((part) => part !== null),
        };
    });
}

/** A drawer menu's action: a `MenuAction` whose label is a line, which the panel says. */
export type DrawerAction = Omit<MenuAction, 'label'> & { readonly label: Words };

/** The open workspace's Settings, as the drawer's footer row opens it. */
export const WORKSPACE_SETTINGS: DrawerAction = { name: 'workspace-settings', label: line('drawer.menu.settings') };

/** Signs out of the workspace on this phone and deletes its copy here (CB-573). */
export const REMOVE_WORKSPACE: DrawerAction = {
    name: 'remove-workspace',
    label: line('drawer.menu.remove'),
    destructive: true,
};

/** Turns the list into its edit mode, each row with a handle to drag (CB-590). */
export const REORDER_WORKSPACES: DrawerAction = { name: 'reorder-workspaces', label: line('drawer.menu.reorder') };

/**
 * A row's long-press menu: Settings for the open workspace, Reorder
 * workspaces while there are two or more (`count`), then Remove from this device.
 */
export function workspaceMenu(row: Pick<DrawerWorkspace, 'active'>, count = 1): DrawerAction[] {
    return [...(row.active ? [WORKSPACE_SETTINGS] : []), ...(count > 1 ? [REORDER_WORKSPACES] : []), REMOVE_WORKSPACE];
}

/** The drawer's heading, and its button that closes it. */
export const DRAWER_TITLE = line('drawer.title');
export const CLOSE_DRAWER = line('drawer.close');

/** The edit mode's way out, in the header where Close was. */
export const REORDER_DONE = line('drawer.done');

/** A screen reader's way to move a row in the edit mode, one place at a time. */
export const MOVE_UP: DrawerAction = { name: 'move-up', label: line('drawer.menu.move-up') };
export const MOVE_DOWN: DrawerAction = { name: 'move-down', label: line('drawer.menu.move-down') };

/** The edit mode's actions for the row at `index` of `count`: none past either end. */
export function reorderActions(index: number, count: number): DrawerAction[] {
    return [...(index > 0 ? [MOVE_UP] : []), ...(index < count - 1 ? [MOVE_DOWN] : [])];
}

/** What a screen reader says for a row in the edit mode: its name, host and place. */
export const reorderRowLabel = (row: Pick<DrawerWorkspace, 'name' | 'host'>, index: number, count: number) =>
    line('drawer.reorder-row', { name: row.name, host: row.host, position: index + 1, total: count });

/** What a screen reader says for a row's handle in the edit mode. */
export const reorderHandleLabel = (row: Pick<DrawerWorkspace, 'name'>) =>
    line('drawer.reorder-handle', { name: row.name });

/** `ids` with the one at `from` moved to `to` (each clamped to the list), the others in their order. */
export function moveWorkspace(ids: readonly string[], from: number, to: number): string[] {
    'worklet';
    const last = ids.length - 1;
    const source = Math.min(last, Math.max(0, from));
    const target = Math.min(last, Math.max(0, to));
    const next = ids.slice();
    if (source === target || last < 0) {
        return next;
    }
    const [moved] = next.splice(source, 1);
    next.splice(target, 0, moved as string);
    return next;
}

/**
 * Where a row dragged from slot `start` by `translationY` points lands: the
 * slot its middle is over, `rowHeight` points a slot, never past either end.
 */
export function dragSlot(start: number, translationY: number, rowHeight: number, count: number): number {
    'worklet';
    if (count <= 0) {
        return 0;
    }
    const moved = rowHeight > 0 ? Math.round(translationY / rowHeight) : 0;
    return Math.min(count - 1, Math.max(0, start + moved));
}

/** The question before Remove from this device, in words (keys of `app.settings`, words.ts). */
export interface RemoveWorkspaceQuestion {
    readonly title: Words;
    readonly message: Words;
    readonly confirm: Words;
    readonly cancel: Words;
}

/**
 * The question before Remove from this device, always asked: what goes and
 * what stays, and the unsent items it loses (`unsent`, null when they couldn't
 * be counted, which is never taken as none). Cancel is the default.
 */
export function removeWorkspaceQuestion(name: string, unsent: number | null): RemoveWorkspaceQuestion {
    return {
        title: settings('remove.question.title', { name }),
        message:
            unsent === 0
                ? settings('remove.question.message', { name })
                : unsent === null
                  ? settings('remove.question.message', { name, context: 'unknown' })
                  : settings('remove.question.message', { name, count: unsent, context: 'unsent' }),
        confirm: settings('remove.question.confirm'),
        cancel: settings('remove.question.cancel'),
    };
}

/** Settings' section for Remove from this device (CB-573): its title, its row and the note under it. */
export const REMOVE_SECTION_TITLE = settings('remove.title');
export const REMOVE_ROW = settings('remove.row');
export const removeRowLabel = (name: string) => settings('remove.label', { name });
export const removeWorkspaceNote = (name: string) => settings('remove.note', { name });

/** What a footer row does: start adding a workspace, open Settings' page, or open a page of the web. */
export type DrawerFooterAction =
    | { readonly kind: 'add-workspace' }
    | { readonly kind: 'settings'; readonly id: typeof MODULE_IDS.settings }
    /** The open workspace's page, in the in-app browser; shown only while a workspace is open. */
    | { readonly kind: 'web'; readonly href: string };

export interface DrawerFooterRow {
    readonly key: 'add-workspace' | 'settings' | 'help';
    readonly label: Words;
    readonly action: DrawerFooterAction;
    readonly testID: string;
}

/** Settings: its page, for the open workspace (the footer's row, and a row's menu). */
export const DRAWER_SETTINGS: DrawerFooterRow = {
    key: 'settings',
    label: line('drawer.settings'),
    action: { kind: 'settings', id: MODULE_IDS.settings },
    testID: 'drawer-settings',
};

/** A footer row's hint when it opens a page of the web. */
export const OPENS_ON_THE_WEB = line('drawer.opens-web');

/** Under the list, as Slack's: Add a workspace, Settings (its page) and Help (the web's). */
export const DRAWER_FOOTER: readonly DrawerFooterRow[] = [
    {
        key: 'add-workspace',
        label: line('drawer.add-workspace'),
        action: { kind: 'add-workspace' },
        testID: 'drawer-add-workspace',
    },
    DRAWER_SETTINGS,
    {
        key: 'help',
        label: line('drawer.help'),
        action: { kind: 'web', href: HELP_HREF },
        testID: 'drawer-help',
    },
];
