import type { StoredLocales } from '../data/registry';

import { type AppLocales, resolveAppLocale } from './choice';

// The app's language in memory, the way device-settings.ts keeps the phone's
// settings: loaded from the registry (migration 12) before the first frame,
// then moved by the device's languages (read again on each return to the
// foreground) and the open workspace's saved preference. No React Native, so
// tests/i18n runs it under Node; src/platform/locale.ts binds it.
//
// Until a workspace's preference is known (launch, before the shell's rows
// are read), the language last shown stands when it came from a preference,
// so the first frame is the one the person saw last; one that came from the
// device follows the device as it is now.

/** Where the language is kept: the registry's `locales` and `setLocales`. */
export interface LocaleStore {
    locales(): Promise<StoredLocales>;
    setLocales(change: Partial<StoredLocales>): Promise<void>;
}

export interface AppLocaleSource {
    /** The language to show now. */
    get(): string;
    /** What the device's languages alone resolve to (the screens before a workspace show it). */
    deviceLocale(): string;
    subscribe(listener: () => void): () => void;
    /** Reads what was kept, with the device's languages now; every later change is kept in `store`. */
    load(store: LocaleStore, device: readonly string[]): Promise<void>;
    /** The device's languages, most preferred first. */
    setDevice(device: readonly string[]): void;
    /** The open workspace's saved preference; null: none, or no workspace open. */
    setPreference(preference: string | null): void;
}

export function createAppLocale(locales: AppLocales, onError: (error: unknown) => void = () => {}): AppLocaleSource {
    let device: readonly string[] = [];
    /** Undefined until a workspace's preference (or its absence) is known. */
    let preference: string | null | undefined;
    let stored: StoredLocales = { device: null, shown: null };
    let store: LocaleStore | null = null;
    const listeners = new Set<() => void>();

    const fromDevice = () => resolveAppLocale({ device }, locales);
    const resolve = () => {
        if (preference !== undefined) {
            return resolveAppLocale({ preference, device }, locales);
        }
        const { shown } = stored;
        const fromPreference = shown !== null && shown !== stored.device && locales.explicit.includes(shown);
        return fromPreference ? shown : fromDevice();
    };

    let current = resolve();
    let currentDevice = fromDevice();
    const settle = () => {
        const next = resolve();
        const nextDevice = fromDevice();
        if (next === current && nextDevice === currentDevice) {
            return;
        }
        current = next;
        currentDevice = nextDevice;
        if (store !== null) {
            store.setLocales({ device: nextDevice, shown: next }).catch(onError);
        }
        for (const listener of [...listeners]) {
            listener();
        }
    };
    const sameTags = (a: readonly string[], b: readonly string[]) =>
        a.length === b.length && a.every((tag, index) => tag === b[index]);

    return {
        get: () => current,
        deviceLocale: () => currentDevice,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        load: async (next, tags) => {
            stored = await next.locales();
            device = [...tags];
            // Told to listeners, stored below once: `store` is still unset.
            settle();
            store = next;
            // A first launch (or a device language that moved while the app was closed) keeps what it resolved.
            if (stored.device !== currentDevice || stored.shown !== current) {
                await next.setLocales({ device: currentDevice, shown: current }).catch(onError);
            }
        },
        setDevice: (tags) => {
            if (!sameTags(tags, device)) {
                device = [...tags];
                settle();
            }
        },
        setPreference: (next) => {
            if (next !== preference) {
                preference = next;
                settle();
            }
        },
    };
}
