/**
 * What the dashboards list remembers for each person in this browser's
 * `localStorage` (CB-404): the grid or list choice, and the dashboards
 * they opened last, newest first. Nothing goes to the server. Every key
 * names the person, so another person signing in on the same browser
 * starts afresh, and signing out forgets them all.
 */
import { forgetOnSignOut } from '../../shell/auth-channel';

export type DashboardListView = 'grid' | 'list';

/** `localStorage` key prefix: `<prefix><person>:view` and `<prefix><person>:recent`. */
const PREFIX = 'socio:dashboards:';
/** How many opened dashboards are kept. */
export const RECENT_KEPT = 8;

const keyOf = (userId: string, what: 'view' | 'recent') => `${PREFIX}${encodeURIComponent(userId)}:${what}`;

function storage(): Storage | undefined {
    try {
        return typeof localStorage === 'undefined' ? undefined : localStorage;
    } catch {
        return undefined;
    }
}

function read(key: string): string | null {
    try {
        return storage()?.getItem(key) ?? null;
    } catch {
        return null;
    }
}

function write(key: string, value: string) {
    try {
        storage()?.setItem(key, value);
    } catch {
        // Storage off or full: the choice lasts for this visit.
    }
}

/** The person's grid or list choice; the grid when they haven't chosen. */
export function readListView(userId: string): DashboardListView {
    return read(keyOf(userId, 'view')) === 'list' ? 'list' : 'grid';
}

export function writeListView(userId: string, view: DashboardListView) {
    write(keyOf(userId, 'view'), view);
}

/** The ids of the dashboards the person opened last, newest first. */
export function readRecent(userId: string): string[] {
    try {
        const ids: unknown = JSON.parse(read(keyOf(userId, 'recent')) ?? '[]');
        return Array.isArray(ids)
            ? ids.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, RECENT_KEPT)
            : [];
    } catch {
        return [];
    }
}

/** A dashboard the person just opened, first in their recent ones. */
export function noteOpened(userId: string, id: string) {
    const ids = [id, ...readRecent(userId).filter((other) => other !== id)].slice(0, RECENT_KEPT);
    write(keyOf(userId, 'recent'), JSON.stringify(ids));
}

/** Bumped by every sign-out: a write asked for before one is never made after it. */
let session = 0;
/** The sign-in a write is asked in (`listPrefsSession`), compared again when it lands. */
export const listPrefsSession = () => session;

/** Forgets every person's choices in this browser (sign-out). */
export function forgetListPrefs() {
    session++;
    const store = storage();
    if (!store) {
        return;
    }
    try {
        const keys: string[] = [];
        for (let i = 0; i < store.length; i++) {
            const key = store.key(i);
            if (key?.startsWith(PREFIX)) {
                keys.push(key);
            }
        }
        keys.forEach((key) => store.removeItem(key));
    } catch {
        // Storage off: nothing was kept.
    }
}

forgetOnSignOut(forgetListPrefs);
