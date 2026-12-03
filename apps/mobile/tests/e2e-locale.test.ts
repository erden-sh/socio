import { describe, expect, it } from 'vitest';

import { deviceLanguage, deviceLanguageCommands, E2E_LOCALE, localePin, readsEnglish } from '../e2e/run.mjs';

// The Maestro flows read the app in en-US whatever the device's language
// (e2e/run.mjs sets the app's own language before each flow).
describe('the e2e flows’ language', () => {
    it('is en-US', () => {
        expect(E2E_LOCALE).toBe('en-US');
    });

    it('sets Android 13’s per-app language through adb', () => {
        expect(localePin('android', 'sh.socio.app.dev', 'emulator-5650')).toEqual([
            {
                tool: 'adb',
                args: ['shell', 'cmd', 'locale', 'set-app-locales', 'sh.socio.app.dev', '--locales', 'en-US'],
            },
        ]);
    });

    it('writes the app’s AppleLanguages and AppleLocale in the simulator', () => {
        expect(localePin('ios', 'sh.socio.app.dev', undefined)).toEqual([
            {
                tool: 'xcrun',
                args: [
                    'simctl',
                    'spawn',
                    'booted',
                    'defaults',
                    'write',
                    'sh.socio.app.dev',
                    'AppleLanguages',
                    '-array',
                    'en-US',
                ],
            },
            {
                tool: 'xcrun',
                args: [
                    'simctl',
                    'spawn',
                    'booted',
                    'defaults',
                    'write',
                    'sh.socio.app.dev',
                    'AppleLocale',
                    '-string',
                    'en_US',
                ],
            },
        ]);
    });

    it('reads the device’s own language: Android’s locale property set, else the image’s; iOS’s first AppleLanguages', () => {
        expect(deviceLanguageCommands('android', 'emulator-5650')).toEqual([
            { tool: 'adb', args: ['shell', 'getprop', 'persist.sys.locale'] },
            { tool: 'adb', args: ['shell', 'getprop', 'ro.product.locale'] },
        ]);
        expect(deviceLanguageCommands('ios', undefined)).toEqual([
            { tool: 'xcrun', args: ['simctl', 'spawn', 'booted', 'defaults', 'read', '-g', 'AppleLanguages'] },
        ]);
        expect(deviceLanguage('android', ['\n', 'en-US\n'])).toBe('en-US');
        expect(deviceLanguage('android', ['es-MX\n', 'en-US\n'])).toBe('es-MX');
        expect(deviceLanguage('android', ['', ''])).toBeNull();
        expect(deviceLanguage('ios', ['(\n    "en-US",\n    "es-419"\n)\n'])).toBe('en-US');
        expect(deviceLanguage('ios', ['(\n    en\n)\n'])).toBe('en');
        expect(deviceLanguage('ios', [''])).toBeNull();
    });

    it('runs only on a device in English, never the pseudo-locale', () => {
        expect(['en-US', 'en', 'en-GB', 'en_US'].map(readsEnglish)).toEqual([true, true, true, true]);
        expect(['es-419', 'pt-BR', 'en-XA', 'eng', null].map(readsEnglish)).toEqual([
            false,
            false,
            false,
            false,
            false,
        ]);
    });
});
