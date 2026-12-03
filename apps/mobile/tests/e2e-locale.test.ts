import { describe, expect, it } from 'vitest';

import { E2E_LOCALE, localePin } from '../e2e/run.mjs';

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
});
