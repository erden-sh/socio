import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { StoredLocales } from '../../src/data/registry';

// src/platform/locale.ts on each platform (socio-147), against fakes: expo-localization's
// `getLocales()`, React Native's Platform and AppState, and socio-device's per-app language calls.
const mocks = vi.hoisted(() => ({
    os: 'android' as 'android' | 'ios',
    /** What expo-localization reports: on Android, the per-app language once one is set. */
    expoLocales: ['en-US'],
    system: ['en-US'],
    app: [] as string[],
    applied: [] as string[],
    missing: false,
    sets: [] as string[][],
    appStateListeners: new Set<(state: string) => void>(),
}));

vi.mock('react-native', () => ({
    Platform: {
        get OS() {
            return mocks.os;
        },
    },
    AppState: {
        currentState: 'active',
        addEventListener: (_type: string, listener: (state: string) => void) => {
            mocks.appStateListeners.add(listener);
            return { remove: () => mocks.appStateListeners.delete(listener) };
        },
    },
}));

vi.mock('expo-localization', () => ({
    getLocales: () => mocks.expoLocales.map((languageTag) => ({ languageTag })),
}));

vi.mock('../../modules/socio-device', () => ({
    appLocales: () => {
        if (mocks.missing) {
            throw new Error('appLocales is not a function');
        }
        return { system: [...mocks.system], app: [...mocks.app], applied: [...mocks.applied] };
    },
    setAppLocales: async (tags: string[]) => {
        mocks.sets.push([...tags]);
        mocks.app = [...tags];
        mocks.applied = [...tags];
        // Android now reports the per-app language as the app's languages.
        mocks.expoLocales = tags.length > 0 ? [...tags] : [...mocks.system];
    },
}));

function memoryStore(initial: StoredLocales = { device: null, shown: null }) {
    let kept = initial;
    return {
        locales: async () => kept,
        setLocales: async (change: Partial<StoredLocales>) => {
            kept = { ...kept, ...change };
        },
    };
}

/** A fresh copy of locale.ts, as at a cold start. */
async function launch(store = memoryStore()) {
    vi.resetModules();
    const locale = await import('../../src/platform/locale');
    await locale.loadAppLocale(store);
    await settled();
    return locale;
}

/** Lets the queued per-app language calls finish. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

const foreground = () => {
    for (const listener of [...mocks.appStateListeners]) {
        listener('active');
    }
};

beforeEach(() => {
    mocks.os = 'android';
    mocks.expoLocales = ['en-US'];
    mocks.system = ['en-US'];
    mocks.app = [];
    mocks.applied = [];
    mocks.missing = false;
    mocks.sets = [];
    mocks.appStateListeners.clear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('the device’s languages', () => {
    it('on Android, are the phone’s own, not the per-app language the app set', async () => {
        mocks.system = ['es-US', 'en-US'];
        mocks.app = ['en-US'];
        mocks.applied = ['en-US'];
        mocks.expoLocales = ['en-US'];
        const { deviceLanguages } = await import('../../src/platform/locale');
        expect(deviceLanguages()).toEqual(['es-US', 'en-US']);
    });

    it('on Android, are led by a per-app language picked in Android’s Settings', async () => {
        mocks.system = ['en-US'];
        mocks.app = ['es-419'];
        const { deviceLanguages } = await import('../../src/platform/locale');
        expect(deviceLanguages()).toEqual(['es-419', 'en-US']);
    });

    it('on Android without the native call, are expo-localization’s', async () => {
        mocks.missing = true;
        mocks.expoLocales = ['pt-BR'];
        const { deviceLanguages } = await import('../../src/platform/locale');
        expect(deviceLanguages()).toEqual(['pt-BR']);
    });

    it('on iOS, are expo-localization’s, and the native calls aren’t used', async () => {
        mocks.os = 'ios';
        mocks.missing = true;
        mocks.expoLocales = ['es-US', 'en-US'];
        const { deviceLanguages } = await import('../../src/platform/locale');
        expect(deviceLanguages()).toEqual(['es-US', 'en-US']);
    });
});

describe('Android’s per-app language', () => {
    it('is left alone at launch with Match my device and none set', async () => {
        await launch();
        expect(mocks.sets).toEqual([]);
    });

    // This build's explicit locales are the ones its bundled words cover (choice.ts): en-US and en-XA.
    it('follows a choice in the app, en-XA as en-US, and Match my device clears it', async () => {
        const { appLocale, APP_LOCALES } = await launch();
        expect(APP_LOCALES.explicit).toEqual(expect.arrayContaining(['en-US', 'en-XA']));
        appLocale.setPreference('en-XA');
        await settled();
        expect(mocks.sets).toEqual([['en-US']]);
        expect(appLocale.get()).toBe('en-XA');
        appLocale.setPreference(null);
        await settled();
        expect(mocks.sets).toEqual([['en-US'], []]);
        appLocale.setPreference('en-US');
        await settled();
        expect(mocks.sets).toEqual([['en-US'], [], ['en-US']]);
    });

    it('keeps reading the phone’s languages once a choice is set (the phone-default path)', async () => {
        mocks.system = ['es-US', 'en-US'];
        mocks.expoLocales = ['es-US', 'en-US'];
        const { appLocale, deviceLanguages } = await launch();
        appLocale.setPreference('en-XA');
        await settled();
        // expo-localization now reports the per-app language; the phone is still in es-US.
        expect(mocks.expoLocales).toEqual(['en-US']);
        expect(deviceLanguages()).toEqual(['es-US', 'en-US']);
        appLocale.setPreference(null);
        await settled();
        expect(mocks.sets).toEqual([['en-US'], []]);
        expect(deviceLanguages()).toEqual(['es-US', 'en-US']);
    });

    it('is set at launch to the kept choice, and not again when Android holds it', async () => {
        const store = memoryStore({ device: 'en-US', shown: 'en-XA' });
        mocks.app = [];
        mocks.applied = ['en-US'];
        await launch(store);
        expect(mocks.sets).toEqual([['en-US']]);
        await launch(store);
        expect(mocks.sets).toEqual([['en-US']]);
    });

    it('isn’t called when nothing changed: the same choice, a return to the foreground', async () => {
        const { appLocale } = await launch();
        appLocale.setPreference('en-XA');
        await settled();
        appLocale.setPreference('en-XA');
        appLocale.setNoWorkspace();
        foreground();
        await settled();
        expect(mocks.sets).toEqual([['en-US']]);
    });

    it('sets the chosen language again on a return to the foreground after Android’s Settings changed it', async () => {
        const { appLocale } = await launch();
        appLocale.setPreference('en-XA');
        await settled();
        expect(mocks.sets).toEqual([['en-US']]);
        // Settings › Apps › Language: es-419, which this build can't show, so what shows stays en-XA.
        mocks.app = ['es-419'];
        foreground();
        await settled();
        expect(appLocale.get()).toBe('en-XA');
        expect(mocks.sets).toEqual([['en-US'], ['en-US']]);
        expect(mocks.app).toEqual(['en-US']);
    });

    it('never calls on iOS', async () => {
        mocks.os = 'ios';
        mocks.missing = true;
        const { appLocale } = await launch();
        appLocale.setPreference('en-XA');
        await settled();
        expect(mocks.sets).toEqual([]);
        expect(console.warn).not.toHaveBeenCalled();
    });
});
