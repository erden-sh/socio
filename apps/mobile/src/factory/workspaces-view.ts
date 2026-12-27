import type { WorkspaceRow } from '../data/registry';
import type { NotificationAvailability } from '../push/permission-ask';
import type { PushPermission } from '../push/subscription';
import { switcherRows } from '../shell/account';
import type { AppLockMethod, AppLockSettings } from '../shell/app-lock';
import { workspaceLogoPath } from '../shell/workspaces';

// What the Workspaces sheet says (board U1; socio-226, socio-221), without React Native, so Node tests hold it.
// One sheet from the workspace icon on every tab: the workspaces on this phone, each with the account signed in
// there (one workspace is one factory for now), Add a workspace, this phone's settings (Notifications, App lock),
// and Sign out of the open workspace only. The rows are Socio's switcher's (shell/account.ts `switcherRows`):
// its order, states and unread.

export const WORKSPACES_TITLE = 'Workspaces';
export const ADD_WORKSPACE = 'Add a workspace';
export const HOLD_TO_REMOVE = 'Touch and hold a workspace to remove it from this phone.';
export const THIS_PHONE = 'This phone';
export const NOTIFICATIONS = 'Notifications';
export const APP_LOCK = 'App lock';
export const OTHERS_STAY = 'Your other workspaces stay signed in on this phone.';
export const CLOSE = 'Close';
export const CLOSE_HINT = 'Closes your workspaces.';
export const SWITCH_HINT = 'Switches to this workspace.';

export interface WorkspaceSheetRow {
    readonly id: string;
    readonly name: string;
    readonly host: string;
    /** The logo's path on the phone, or null: its letter tile. */
    readonly logoPath: string | null;
    /** The account signed in there, and what the person must know about it ("Waiting to send", "Signed out"). */
    readonly account: string | null;
    readonly unreadLabel: string | null;
    /** The open workspace: checked, and tapping it only closes the sheet. */
    readonly open: boolean;
    /** What a screen reader says: Socio's switcher's words (name, host, person, state, unread). */
    readonly label: string;
    readonly testID: string;
}

/** What the sheet shows: the rows, the open workspace's name (for Sign out) and who is signed in there. */
export interface WorkspacesData {
    readonly rows: readonly WorkspaceSheetRow[];
    /** Null where no workspace is open: no Sign out. */
    readonly openName: string | null;
    readonly signedIn: string | null;
}

/** The long-press menu's one action on a row (board U1's footnote). */
export const REMOVE_FROM_PHONE = { name: 'remove', label: 'Remove from this phone', destructive: true } as const;

type Source = Parameters<typeof switcherRows>[0][number] & Pick<WorkspaceRow, 'logo'>;

/** The sheet's workspaces from the registry's rows; `root` is the app's document directory. */
export function workspaceSheetRows(
    rows: readonly Source[],
    openId: string | null,
    root: string,
): readonly WorkspaceSheetRow[] {
    const logos = new Map(rows.map((row) => [row.id, row.logo]));
    return switcherRows(rows, openId).map((row) => {
        // A state the person must know, else its queue waiting while another workspace is open.
        const notice =
            row.badge === 'ended' || row.badge === 'locked' || row.badge === 'failed'
                ? row.badgeLabel
                : row.waitingLabel;
        const who = row.personEmail ?? row.personName;
        const account = [who, notice].filter((part) => part !== null && part !== '').join(' · ');
        return {
            id: row.id,
            name: row.name,
            host: row.host,
            logoPath: workspaceLogoPath(root, row.id, logos.get(row.id) ?? null),
            account: account === '' ? null : account,
            unreadLabel: row.unreadLabel,
            open: row.open,
            label: row.accessibilityLabel,
            testID: `workspaces-${row.host}`,
        };
    });
}

/** Under the settings: who is signed in to the open workspace, and their role ("Signed in as Ada L. · Member"). */
export function signedInLine(person: string | null, role: string | null): string | null {
    if (person === null || person === '') {
        return role === null ? null : `Signed in · ${role}`;
    }
    return role === null ? `Signed in as ${person}` : `Signed in as ${person} · ${role}`;
}

/** The sign-out button: only the open workspace. */
export const signOutLabel = (workspace: string) => `Sign out of ${workspace}`;

/** The Notifications row: its value and what a tap does, or null where this build can't have them. */
export function notificationsRow(
    availability: NotificationAvailability,
    permission: PushPermission | null,
): { readonly value: string; readonly tap: 'settings' | 'ask' } | null {
    if (availability === 'build') {
        return null;
    }
    if (permission === 'granted') {
        return { value: 'On', tap: 'settings' };
    }
    if (permission === 'undetermined') {
        return { value: 'Turn on', tap: 'ask' };
    }
    // Denied, or not read yet: the phone's Settings say.
    return { value: permission === 'denied' ? 'Off' : '', tap: 'settings' };
}

const METHOD_WORDS: Readonly<Record<AppLockMethod, string>> = {
    'face-id': 'Face ID',
    'touch-id': 'Touch ID',
    fingerprint: 'Your fingerprint',
    face: 'Face unlock',
    biometrics: 'Your fingerprint or face',
    passcode: 'Your passcode',
    none: 'Your passcode',
    unknown: 'Your passcode',
};

/**
 * The App lock row (board U1: "Face ID when Factory opens"): on and fixed while a workspace requires it, off and fixed
 * with nothing to unlock with, else the person's own choice.
 */
export function appLockLine(
    lock: AppLockSettings,
    os: 'ios' | 'android',
): { readonly subtitle: string; readonly on: boolean; readonly disabled: boolean } {
    const method = lock.method === 'passcode' && os === 'android' ? 'Your screen lock' : METHOD_WORDS[lock.method];
    const when = `${method} when Factory opens`;
    if (lock.required.length > 0) {
        const names = lock.required.map((workspace) => workspace.name).join(', ');
        return { subtitle: `${when}. Required by ${names}.`, on: true, disabled: true };
    }
    if (lock.method === 'none') {
        return {
            subtitle:
                os === 'ios'
                    ? 'Set up Face ID, Touch ID or a passcode on this iPhone first.'
                    : 'Set a screen lock on this phone first.',
            on: false,
            disabled: true,
        };
    }
    return { subtitle: when, on: lock.chosen, disabled: lock.method === 'unknown' };
}
