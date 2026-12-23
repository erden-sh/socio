import type { DeviceSummary } from '@socio/shared/device-sign-in';

import { settings, type Words } from '../i18n/words';

// My devices (Settings → My devices): the web's Devices card (packages/client's DevicesCard.tsx)
// and its "Sign out everywhere" (AccountSettings.tsx), in its words: `settings.devices` and
// `settings.account`, with `settings`' names of the app's own Google and Apple sign-ins. What the
// web has no words for (the page's name, this phone's own sign-out, the question before signing
// out everywhere, which the web asks none) is `app.settings`' `devices.*`. A device's name is data.
// No React Native, so tests/shell runs it under Node.

const DEVICES = 'settings.devices';
const ACCOUNT = 'settings.account';

function line(ns: string, key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${ns}:${key}` } : { key: `${ns}:${key}`, values };
}
const devices = (key: string, values?: Words['values']) => line(DEVICES, key, values);

/** Seen in the last 10 minutes reads "last seen now" (the web's `ACTIVE_NOW_MS`, people-format.ts). */
export const ACTIVE_NOW_MS = 10 * 60_000;

/** The Settings row and the page's title. */
export const DEVICES_PAGE = {
    section: settings('devices.section'),
    title: settings('devices.title'),
    row: settings('devices.title'),
    rowNote: settings('devices.row-note'),
    intro: devices('intro'),
    list: devices('list'),
    empty: devices('empty'),
    loadFailed: devices('loadFailed'),
    signOutFailed: devices('signOutFailed'),
    current: devices('current'),
    tryAgain: settings('devices.try-again'),
} as const;

/** The web's Sessions card: its title, its line, the button and its failure. */
export const SESSIONS = {
    title: line(ACCOUNT, 'sessions.title'),
    description: line(ACCOUNT, 'sessions.description'),
    button: line(ACCOUNT, 'sessions.signOutEverywhere'),
    failed: line(ACCOUNT, 'sessions.failed'),
} as const;

const PLATFORM_KEYS: Readonly<Record<string, string>> = { ios: 'platforms.ios', android: 'platforms.android' };
const METHOD_KEYS: Readonly<Record<string, string>> = {
    link: 'methods.link',
    'link:email': 'methods.linkEmail',
    passkey: 'methods.passkey',
    password: 'methods.password',
};
const known = (map: Readonly<Record<string, string>>, key: string) => Object.hasOwn(map, key);

/** A provider's id as the web names it: the app's own Google and Apple by key, any other its id capitalized. */
function providerName(id: string): Words | string {
    if (id === 'google-native' || id === 'apple-native') {
        return line('settings', `providers.${id}`);
    }
    return id ? id[0]!.toUpperCase() + id.slice(1) : id;
}

function methodName(method: string): Words | string {
    if (method.startsWith('provider:')) {
        return providerName(method.slice('provider:'.length));
    }
    return known(METHOD_KEYS, method) ? devices(METHOD_KEYS[method]!) : providerName(method);
}

const sameYear = (at: number, now: number) => new Date(at).getFullYear() === new Date(now).getFullYear();

/** "last seen 25 min ago", "last seen yesterday", "last seen Oct 2", as the web's card says it. */
export function lastSeenLine(at: number, now: number): Words {
    const ms = Math.max(0, now - at);
    if (ms < ACTIVE_NOW_MS) {
        return devices('lastSeen.now');
    }
    if (ms < 3_600_000) {
        return devices('lastSeen.minutes', { count: Math.round(ms / 60_000) });
    }
    if (ms < 86_400_000) {
        return devices('lastSeen.hours', { count: Math.round(ms / 3_600_000) });
    }
    const days = Math.floor(ms / 86_400_000);
    if (days === 1) {
        return devices('lastSeen.yesterday');
    }
    if (days < 14) {
        return devices('lastSeen.days', { count: days });
    }
    if (days < 35) {
        return devices('lastSeen.weeks', { count: Math.floor(days / 7) });
    }
    return sameYear(at, now)
        ? devices('lastSeen.date', { at })
        : devices('lastSeen.date', { at, context: 'otherYear' });
}

/** What a device's row says under its name: platform · state · last seen · since (the web's `useDeviceDetails`). */
export function deviceDetails(device: DeviceSummary, now: number): readonly Words[] {
    const parts: Words[] = [];
    if (device.platform !== null && known(PLATFORM_KEYS, device.platform)) {
        parts.push(devices(PLATFORM_KEYS[device.platform]!));
    }
    if (device.state === 'active') {
        parts.push(
            device.signInMethod
                ? devices('details.by', { method: methodName(device.signInMethod) })
                : devices('details.signedOut'),
        );
    } else if (device.state === 'revoked_and_erase') {
        // The phone erases its copy when it next reaches the server.
        parts.push(devices('details.eraseRequested'));
    } else {
        parts.push(devices('details.signedOut'));
    }
    const seen = device.lastSeenAt === null ? Number.NaN : Date.parse(device.lastSeenAt);
    if (Number.isFinite(seen)) {
        parts.push(lastSeenLine(seen, now));
    }
    const since = Date.parse(device.createdAt);
    if (Number.isFinite(since)) {
        parts.push(
            sameYear(since, now)
                ? devices('details.since', { at: since })
                : devices('details.since', { at: since, context: 'otherYear' }),
        );
    }
    return parts;
}

/** What the person may do to a device: only a signed-in one, as the web; this phone only signs out. */
export type DeviceAction = 'sign-out' | 'erase';

export interface DeviceRow {
    readonly id: string;
    readonly label: string;
    readonly current: boolean;
    readonly details: readonly Words[];
    readonly actions: readonly DeviceAction[];
    readonly testID: string;
}

/** Whether a device holds a live session: `active`, with the method its session began by. */
const signedIn = (device: DeviceSummary) => device.state === 'active' && Boolean(device.signInMethod);

/**
 * The list's rows, as the server sends them: this phone first, then the rest in the server's order.
 * A signed-in device has Sign out and Sign out and erase; this phone only Sign out, which is the
 * app's own sign-out (it wipes the copy anyway); one with no live session none (signed out, erasing,
 * or `active` with no `signInMethod`: signed out normally).
 */
export function deviceRows(list: readonly DeviceSummary[], now: number): readonly DeviceRow[] {
    const ordered = [...list.filter((device) => device.current), ...list.filter((device) => !device.current)];
    return ordered.map((device) => ({
        id: device.id,
        label: device.label,
        current: device.current,
        details: deviceDetails(device, now),
        // Only a live session can be ended: a device signed out normally stays `active` with no method.
        // This phone's own is live by the request that read the list, so it keeps Sign out while active.
        actions: device.current
            ? device.state === 'active'
                ? ['sign-out']
                : []
            : signedIn(device)
              ? ['sign-out', 'erase']
              : [],
        testID: `device-${device.id}`,
    }));
}

/** A row's action button: its words and its name for screen readers. */
export function actionButton(action: DeviceAction, device: string): { readonly label: Words; readonly a11y: Words } {
    return action === 'erase'
        ? { label: devices('erase.button'), a11y: devices('erase.label', { device }) }
        : { label: devices('signOut.button'), a11y: devices('signOut.label', { device }) };
}

/** What the confirm sheet asks about. */
export type Ending =
    | { readonly kind: 'device'; readonly id: string; readonly label: string; readonly erase: boolean }
    | { readonly kind: 'this-device'; readonly label: string }
    | { readonly kind: 'everywhere' };

export interface EndQuestion {
    readonly title: Words;
    readonly body: Words;
    readonly confirm: Words;
    readonly cancel: Words;
    readonly testID: string;
}

/**
 * This phone's unsent items in the words, as the account sheet's sign-out asks: none, a count, or
 * null when they couldn't be counted (never taken as none).
 */
const unsentValues = (unsent: number | null): Words['values'] =>
    unsent === 0 ? {} : unsent === null ? { context: 'unknown' } : { context: 'unsent', count: unsent };

/** The confirm sheet's words: the web's for another device, the app's own for this phone and everywhere. */
export function endQuestion(ending: Ending, unsent: number | null): EndQuestion {
    const cancel = settings('devices.cancel');
    switch (ending.kind) {
        case 'device':
            return ending.erase
                ? {
                      title: devices('erase.title', { device: ending.label }),
                      body: devices('erase.body', { device: ending.label }),
                      confirm: devices('erase.action'),
                      cancel,
                      testID: 'device-erase-sheet',
                  }
                : {
                      title: devices('signOut.title', { device: ending.label }),
                      body: devices('signOut.body', { device: ending.label }),
                      confirm: devices('signOut.action'),
                      cancel,
                      testID: 'device-sign-out-sheet',
                  };
        case 'this-device':
            return {
                title: devices('signOut.title', { device: ending.label }),
                body: settings('devices.this-body', unsentValues(unsent)),
                confirm: devices('signOut.action'),
                cancel,
                testID: 'device-sign-out-this-sheet',
            };
        case 'everywhere':
            return {
                title: settings('devices.everywhere-title'),
                body: settings('devices.everywhere-body', unsentValues(unsent)),
                confirm: SESSIONS.button,
                cancel,
                testID: 'devices-sign-out-everywhere-sheet',
            };
    }
}

/** Said once a device was signed out (or erased), as the web's toast. */
export const endedLine = (label: string, erase: boolean): Words =>
    erase ? devices('erase.done', { device: label }) : devices('signOut.done', { device: label });
