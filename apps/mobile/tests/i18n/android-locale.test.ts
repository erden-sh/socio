import { describe, expect, it, vi } from 'vitest';

import {
    androidAppLocales,
    androidDeviceLanguages,
    type AndroidLocaleLists,
    followChosenLocale,
    setInAndroidSettings,
} from '../../src/i18n/android-locale';

// Android's per-app language follows the app's chosen language (socio-147), against a fake
// socio-device: what Android holds (`appLocales`) and what the app sets (`setAppLocales`).
function fakeAndroid(initial: Partial<AndroidLocaleLists> = {}) {
    let lists: AndroidLocaleLists = { system: ['en-US'], app: [], applied: [], ...initial };
    const native = {
        appLocales: vi.fn(() => lists),
        setAppLocales: vi.fn(async (tags: string[]) => {
            lists = { ...lists, app: [...tags], applied: [...tags] };
        }),
    };
    return { native, lists: () => lists, settings: (app: string[]) => (lists = { ...lists, app }) };
}

describe('the per-app languages for the app’s chosen language', () => {
    it.each([
        ['en-US', ['en-US']],
        ['es-419', ['es-419']],
        ['es-US', ['es-US']],
        ['pt-BR', ['pt-BR']],
        // Android's own en-XA would turn every word it draws pseudo.
        ['en-XA', ['en-US']],
    ])('%s: %j', (chosen, tags) => {
        expect(androidAppLocales(chosen)).toEqual(tags);
    });

    it('none for Match my device', () => {
        expect(androidAppLocales(null)).toEqual([]);
    });
});

describe('the device’s languages on Android', () => {
    it('are the phone’s, not the per-app language the app set', () => {
        const lists = { system: ['es-US', 'en-US'], app: ['pt-BR'], applied: ['pt-BR'] };
        expect(setInAndroidSettings(lists)).toBe(false);
        expect(androidDeviceLanguages(lists)).toEqual(['es-US', 'en-US']);
    });

    it('are led by a per-app language the person picked in Android’s Settings', () => {
        const lists = { system: ['en-US', 'es-US'], app: ['es-419'], applied: [] };
        expect(setInAndroidSettings(lists)).toBe(true);
        expect(androidDeviceLanguages(lists)).toEqual(['es-419', 'en-US', 'es-US']);
        // One the person picked over the app's own.
        expect(androidDeviceLanguages({ ...lists, applied: ['en-US'] })).toEqual(['es-419', 'en-US', 'es-US']);
        // Each tag once.
        expect(androidDeviceLanguages({ system: ['es-419', 'en-US'], app: ['es-419'], applied: [] })).toEqual([
            'es-419',
            'en-US',
        ]);
    });

    it('are the phone’s with no per-app language, whatever the app set before (AppCompat after a relaunch)', () => {
        const lists = { system: ['en-US'], app: [], applied: ['en-US'] };
        expect(setInAndroidSettings(lists)).toBe(false);
        expect(androidDeviceLanguages(lists)).toEqual(['en-US']);
    });
});

describe('following the chosen language', () => {
    it('sets the chosen language, en-XA as en-US', async () => {
        const android = fakeAndroid();
        expect(await followChosenLocale(android.native, 'en-XA')).toEqual(['en-US']);
        expect(android.native.setAppLocales).toHaveBeenCalledExactlyOnceWith(['en-US']);
        expect(android.lists()).toEqual({ system: ['en-US'], app: ['en-US'], applied: ['en-US'] });
    });

    it('clears it for Match my device', async () => {
        const android = fakeAndroid({ app: ['es-419'], applied: ['es-419'] });
        expect(await followChosenLocale(android.native, null)).toEqual([]);
        expect(android.native.setAppLocales).toHaveBeenCalledExactlyOnceWith([]);
        expect(android.lists().app).toEqual([]);
    });

    it('calls nothing when Android already holds it', async () => {
        const android = fakeAndroid({ app: ['en-US'], applied: ['en-US'] });
        expect(await followChosenLocale(android.native, 'en-XA')).toBeNull();
        expect(await followChosenLocale(android.native, 'en-US')).toBeNull();
        const none = fakeAndroid();
        expect(await followChosenLocale(none.native, null)).toBeNull();
        expect(android.native.setAppLocales).not.toHaveBeenCalled();
        expect(none.native.setAppLocales).not.toHaveBeenCalled();
    });

    it('calls once per change, and not again for the same choice', async () => {
        const android = fakeAndroid();
        for (const chosen of ['pt-BR', 'pt-BR', 'en-XA', 'en-US', null, null]) {
            await followChosenLocale(android.native, chosen);
        }
        expect(android.native.setAppLocales.mock.calls).toEqual([[['pt-BR']], [['en-US']], [[]]]);
    });

    it('sets it again at launch when Android no longer holds it (AppCompat below 13 keeps it per process)', async () => {
        const android = fakeAndroid({ app: [], applied: ['es-US'] });
        expect(await followChosenLocale(android.native, 'es-US')).toEqual(['es-US']);
    });

    it('leaves a per-app language from Android’s Settings with Match my device, and replaces it for a chosen one', async () => {
        const android = fakeAndroid();
        android.settings(['es-419']);
        expect(await followChosenLocale(android.native, null)).toBeNull();
        expect(android.lists().app).toEqual(['es-419']);
        expect(await followChosenLocale(android.native, 'pt-BR')).toEqual(['pt-BR']);
        expect(android.lists().app).toEqual(['pt-BR']);
        // Now the app's own: Match my device clears it.
        expect(await followChosenLocale(android.native, null)).toEqual([]);
    });

    it('takes over a chosen language Android already holds from its Settings, so Match my device clears it', async () => {
        const android = fakeAndroid({ system: ['es-US'] });
        android.settings(['en-US']);
        expect(await followChosenLocale(android.native, 'en-XA')).toEqual(['en-US']);
        expect(android.lists()).toEqual({ system: ['es-US'], app: ['en-US'], applied: ['en-US'] });
        expect(await followChosenLocale(android.native, 'en-XA')).toBeNull();
        expect(await followChosenLocale(android.native, null)).toEqual([]);
        expect(android.lists().app).toEqual([]);
        expect(android.native.setAppLocales.mock.calls).toEqual([[['en-US']], [[]]]);
    });
});
