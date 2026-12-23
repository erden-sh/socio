import type { StoredLocales } from '../data/registry';

import { type AppLocales, resolveAppLocale } from './choice';

// The app's language in memory, the way device-settings.ts keeps the phone's
// settings: loaded from the registry (migration 12) before the first frame,
// then moved by the device's languages (read again on each return to the
// foreground) and the open workspace's saved preference. No React Native, so
// tests/i18n runs it under Node; src/platform/locale.ts binds it.
//
// With no workspace's preference to go by (launch, before the shell's rows
// are read; the lock and Add workspace, where no workspace is open), the
// language last shown stands when a preference chose it, so the lock speaks
// the language the person chose, en-XA included; one that came from the
// device follows the device as it is now. The registry keeps it beside the
// device's own (`shown`, `device`): when the two are the same, the choice and
// the device can't be told apart, and the device's languages now decide. A
// wipe (sign-out, leaving, an erased device, ...) forgets it (`forget`): no
// workspace's choice outlives the workspace on the device.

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
    /**
     * The language a preference chose, when that is what shows (the open workspace's, or the one a
     * preference last chose while none is open); null: the device's languages decide (Match my device).
     * Android's per-app language follows it (src/platform/locale.ts).
     */
    chosen(): string | null;
    /** Calls `listener` when what shows, the device's locale or the chosen language changes. */
    subscribe(listener: () => void): () => void;
    /** Reads what was kept, with the device's languages now; every later change is kept in `store`. */
    load(store: LocaleStore, device: readonly string[]): Promise<void>;
    /** The device's languages, most preferred first. */
    setDevice(device: readonly string[]): void;
    /** The open workspace's saved preference; null: none (Match my device). */
    setPreference(preference: string | null): void;
    /** No workspace is open (the lock, Add workspace): the language a preference last chose stands, else the device's. */
    setNoWorkspace(): void;
    /** A workspace was wiped: the language a preference last chose is forgotten, until a workspace's preference is told again. */
    forget(): void;
}

export function createAppLocale(locales: AppLocales, onError: (error: unknown) => void = () => {}): AppLocaleSource {
    let device: readonly string[] = [];
    /** Undefined while no workspace's preference is known: launch, or no workspace open. */
    let preference: string | null | undefined;
    /** What the registry holds, as last read or written. */
    let kept: StoredLocales = { device: null, shown: null };
    /** A wipe since a workspace's preference was last told: what shows may be the wiped one's, so it isn't kept. */
    let forgotten = false;
    let store: LocaleStore | null = null;
    const listeners = new Set<() => void>();

    const fromDevice = () => resolveAppLocale({ device }, locales);
    /** The language a preference last chose, kept on the device; null: none, or one this build can't show. */
    const lastChosen = () => {
        const { shown } = kept;
        return !forgotten && shown !== null && shown !== kept.device && locales.explicit.includes(shown) ? shown : null;
    };
    const resolve = () =>
        preference !== undefined ? resolveAppLocale({ preference, device }, locales) : (lastChosen() ?? fromDevice());
    /** The preference that decides what shows, as resolveAppLocale reads it; null: the device's languages. */
    const chosenNow = () =>
        preference !== undefined
            ? preference !== null && locales.explicit.includes(preference)
                ? preference
                : null
            : lastChosen();

    let current = resolve();
    let currentDevice = fromDevice();
    let currentChosen = chosenNow();
    /** Writes what shows now (nothing chosen after a wipe), unless the registry has it or isn't loaded yet. */
    const keep = async () => {
        const next: StoredLocales = { device: currentDevice, shown: forgotten ? null : current };
        if (store === null || (next.device === kept.device && next.shown === kept.shown)) {
            return;
        }
        kept = next;
        await store.setLocales(next).catch(onError);
    };
    const settle = () => {
        const next = resolve();
        const nextDevice = fromDevice();
        const nextChosen = chosenNow();
        const changed = next !== current || nextDevice !== currentDevice || nextChosen !== currentChosen;
        current = next;
        currentDevice = nextDevice;
        currentChosen = nextChosen;
        void keep();
        if (changed) {
            for (const listener of [...listeners]) {
                listener();
            }
        }
    };
    const sameTags = (a: readonly string[], b: readonly string[]) =>
        a.length === b.length && a.every((tag, index) => tag === b[index]);

    return {
        get: () => current,
        deviceLocale: () => currentDevice,
        chosen: () => currentChosen,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        load: async (next, tags) => {
            kept = await next.locales();
            device = [...tags];
            // Told to listeners, kept below once: `store` is still unset.
            settle();
            store = next;
            // A first launch, a device language that moved while the app was closed, or a wipe before
            // the load (launch finishes the ones a kill left) keeps what it resolved.
            await keep();
        },
        setDevice: (tags) => {
            if (!sameTags(tags, device)) {
                device = [...tags];
                settle();
            }
        },
        setPreference: (next) => {
            forgotten = false;
            preference = next;
            settle();
        },
        setNoWorkspace: () => {
            forgotten = false;
            preference = undefined;
            settle();
        },
        forget: () => {
            forgotten = true;
            settle();
        },
    };
}
