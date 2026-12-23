import * as LocalAuthentication from 'expo-local-authentication';
import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

import type { Registry } from '../data/registry';
import { type AppLockSettings, type AppLockState, createAppLock } from '../shell/app-lock';

import { forgetAppSnapshots } from './app-snapshots';
import { appState } from './app-state';
import { createLocalAuthentication } from './local-authentication';

// The app lock on this phone (src/shell/app-lock.ts): expo-local-authentication's
// prompt (local-authentication.ts), AppState and the registry. Launch starts it
// before the first frame (device-store.ts), so a cold start opens on the lock
// screen; the cover is screens/app-lock.tsx, over everything in src/app.tsx.

export const APP_LOCK_OS: 'ios' | 'android' = Platform.OS === 'ios' ? 'ios' : 'android';

export const appLock = createAppLock({
    auth: createLocalAuthentication(LocalAuthentication, APP_LOCK_OS),
    appState,
    onError: (error) => console.warn('[app-lock]', error),
});

let registry: Pick<Registry, 'setAppLockRequired'> | null = null;

/** The cold start: reads the policy and the person's choice, and locks when the lock is on. */
export async function startAppLock(store: Registry): Promise<void> {
    registry = store;
    await appLock.start(store);
}

/**
 * The open workspace's policy as a network answer of its `/api/state` says it now
 * (`settings.appPolicy.appLock`; the scope's `onAppLockPolicy`, never the cached row), kept in the
 * registry; a change is read again at once.
 */
export async function keepAppLockPolicy(id: string, required: boolean): Promise<void> {
    if (registry === null) {
        return;
    }
    // /api/state answers every few seconds: write only a change.
    const before = appLock.settings().required.some((workspace) => workspace.id === id);
    if (before === required) {
        return;
    }
    await registry.setAppLockRequired(id, required);
    await appLock.refresh();
}

/** Settings' switch: turning it on asks first. A lock turned on forgets the switcher's old pictures (iOS). */
export async function chooseAppLock(on: boolean, prompt: string): Promise<boolean> {
    const kept = await appLock.setChoice(on, prompt);
    if (kept && on) {
        void forgetAppSnapshots('app lock on');
    }
    return kept;
}

/** What covers the app now. */
export function useAppLockState(): AppLockState {
    return useSyncExternalStore(appLock.subscribe, appLock.get);
}

/** The lock's settings, for Settings' row. */
export function useAppLockSettings(): AppLockSettings {
    return useSyncExternalStore(appLock.subscribe, appLock.settings);
}
