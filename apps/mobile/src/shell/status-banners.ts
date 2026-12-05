import type { Words } from '../i18n/words';

import { UPDATE_DISMISS_LINE, updateBannerCopy } from './client-update';
import { EXPIRED_LINE, RECONNECTING_LINE, SIGN_IN_LINE, UPDATE_NEEDED_LINE } from './session';

// The banners over a tab's content (StatusBanners, shell-parts.tsx), under Node: which show, in
// order, each as an `app.shell` key chosen by the workspace's state, never by a server's words.
// - Expired, with Sign in: the session ran out (reads work, writes wait);
// - the update banner while the minimum-version gate is closed (the server is too old);
// - the newer-app banner while this app is below the version the server recommends, until
//   dismissed for that version (CB-553; below the minimum, Update Socio shows instead of the tabs);
//   the version is a number the app compared, said through the key;
// - "Reconnecting…" while the server is away (the scheduler's status), unless Expired says more.

export interface StatusInput {
    /** The session state is `expired`. */
    readonly expired: boolean;
    /** The minimum-version gate is closed. */
    readonly outdated: boolean;
    /** The version the server recommends, while this app is below it and it isn't dismissed. */
    readonly recommended: string | null;
    /** The scheduler's status: the server is away. */
    readonly reconnecting: boolean;
}

export type StatusBannerId = 'session-expired' | 'update-needed' | 'update-recommended' | 'reconnecting';

export interface StatusBanner {
    /** Also the banner's testID. */
    readonly id: StatusBannerId;
    readonly tone: 'warning' | 'info';
    readonly line: Words;
    /** Its button: Sign in again, or dismiss for this version; none for the others. */
    readonly action: { readonly kind: 'sign-in' | 'dismiss'; readonly label: Words } | null;
}

/** The banners that show now, in order. */
export function statusBanners(input: StatusInput): StatusBanner[] {
    const banners: StatusBanner[] = [];
    if (input.expired) {
        banners.push({
            id: 'session-expired',
            tone: 'warning',
            line: EXPIRED_LINE,
            action: { kind: 'sign-in', label: SIGN_IN_LINE },
        });
    }
    if (input.outdated) {
        banners.push({ id: 'update-needed', tone: 'info', line: UPDATE_NEEDED_LINE, action: null });
    }
    if (input.recommended !== null) {
        banners.push({
            id: 'update-recommended',
            tone: 'info',
            line: updateBannerCopy(input.recommended),
            action: { kind: 'dismiss', label: UPDATE_DISMISS_LINE },
        });
    }
    if (input.reconnecting && !input.expired) {
        banners.push({ id: 'reconnecting', tone: 'warning', line: RECONNECTING_LINE, action: null });
    }
    return banners;
}
