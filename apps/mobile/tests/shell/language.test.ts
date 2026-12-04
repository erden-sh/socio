import { describe, expect, it, vi } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { SUPPORTED_LOCALES } from '@socio/i18n/registry';
import type { UserPreferences } from '@socio/shared/voice/dictation';

import { createAppLocale } from '../../src/i18n/app-locale';
import { APP_NAMESPACES, BUNDLED } from '../../src/i18n/bundled';
import { appLocales } from '../../src/i18n/choice';
import type { AuthedFetch, AuthedRequestInit } from '../../src/net/authed-fetch';
import {
    chooseLanguage,
    LANGUAGE_COPY,
    type LanguageSaver,
    languageName,
    languageRows,
    offeredLanguages,
    savedLanguage,
    showsLanguagePicker,
} from '../../src/shell/language';
import { createNotificationSettings, PREFERENCES_PATH } from '../../src/sync/notification-settings';
import type { NotificationSettingsOutcome } from '../../src/sync/notification-settings';
import { en } from '../helpers/words';
import { fakeNetwork, WIFI } from '../sync/fakes';

// Settings' Language: which locales it offers, and what a choice does. The choice is the person's
// own `preferences.locale` on the workspace's server (`PATCH /api/preferences`, the request the web's
// Settings › Language sends), and the app's language moves only once the server kept it.

const ELIGIBLE = appLocales(BUNDLED, APP_NAMESPACES);

const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Call {
    readonly url: string;
    readonly init: AuthedRequestInit | undefined;
}

/** The scope's real preferences requests over a fake server answering `answer`. */
function server(answer: (body: { locale?: unknown }) => Response | Promise<Response>, saved?: string) {
    const calls: Call[] = [];
    let stored: UserPreferences = {
        dictation: null,
        roomPresence: 'shown',
        ...(saved === undefined ? {} : { locale: saved }),
    };
    const fetch: AuthedFetch = async (url, init) => {
        calls.push({ url, init });
        return answer(init?.json as { locale?: unknown });
    };
    const saver = createNotificationSettings({
        fetch,
        network: fakeNetwork(WIFI),
        away: () => false,
        hold: () => null,
        stored: () => stored,
        confirmPreferences: (preferences) => {
            stored = preferences;
        },
    });
    return { saver, calls, stored: () => stored };
}

/** The app's language as the app keeps it (app-locale.ts), on an English phone, with en-XA allowed as a preference. */
function language() {
    const locale = createAppLocale(ELIGIBLE);
    locale.setDevice(['en-US']);
    locale.setPreference(null);
    return locale;
}

describe('the locales Settings › Language offers', () => {
    it('are the eligible ones, and en-XA in test builds only', () => {
        // Today only en-US passes the coverage gate: a store build shows no picker at all.
        expect(ELIGIBLE.eligible).toEqual(['en-US']);
        expect(offeredLanguages(ELIGIBLE, false)).toEqual(['en-US']);
        expect(showsLanguagePicker(offeredLanguages(ELIGIBLE, false))).toBe(false);
        expect(offeredLanguages(ELIGIBLE, true)).toEqual(['en-US', 'en-XA']);
        expect(showsLanguagePicker(offeredLanguages(ELIGIBLE, true))).toBe(true);
    });

    it('add a locale once its words pass the coverage gate, and never a partial one', () => {
        // A whole es-419 (every key of the app's namespaces) and a partial one, built here.
        const whole = Object.fromEntries(APP_NAMESPACES.map((ns) => [ns, BUNDLED['en-US']![ns]!])) as Record<
            string,
            Dictionary
        >;
        const withWhole = appLocales({ ...BUNDLED, 'es-419': whole }, APP_NAMESPACES);
        expect(offeredLanguages(withWhole, false)).toEqual(['en-US', 'es-419', 'es-US']);
        const partial = { common: whole.common! };
        const withPartial = appLocales({ ...BUNDLED, 'es-419': partial }, APP_NAMESPACES);
        expect(offeredLanguages(withPartial, false)).toEqual(['en-US']);
        expect(offeredLanguages(withPartial, true)).toEqual(['en-US', 'en-XA']);
    });

    it('name Match my device with the device’s language, then each locale by its name', () => {
        const rows = languageRows(['en-US', 'en-XA'], 'en-US');
        expect(rows.map((row) => [row.value, en(row.label), row.testID])).toEqual([
            [null, 'Match my device (currently English (United States))', 'settings-language-device'],
            ['en-US', 'English (United States)', 'settings-language-en-US'],
            ['en-XA', 'Pseudo-locale (for testing)', 'settings-language-en-XA'],
        ]);
    });

    it('have a name for every registered locale (Hermes has no Intl.DisplayNames)', () => {
        for (const locale of SUPPORTED_LOCALES) {
            const name = en(languageName(locale));
            expect(name, locale).not.toContain('language.names');
            expect(name, locale).not.toBe('');
        }
    });

    it('read the saved choice from the shell row’s preferences', () => {
        expect(savedLanguage(undefined)).toBeNull();
        expect(savedLanguage({ dictation: null })).toBeNull();
        expect(savedLanguage({ dictation: null, locale: null })).toBeNull();
        expect(savedLanguage({ dictation: null, locale: 'en-XA' })).toBe('en-XA');
    });
});

describe('choosing a language', () => {
    it('saves the person’s own preference, then shows it', async () => {
        const s = server((body) => json(200, { dictation: null, roomPresence: 'shown', locale: body.locale }));
        const locale = language();
        expect(locale.get()).toBe('en-US');
        const line = await chooseLanguage('en-XA', s.saver, (preference) => locale.setPreference(preference));
        expect(line).toBeNull();
        expect(locale.get()).toBe('en-XA');
        // The person's own preferences, as the web's picker sends them: the field alone, nothing
        // workspace-wide and no other preference.
        expect(s.calls).toEqual([{ url: PREFERENCES_PATH, init: { method: 'PATCH', json: { locale: 'en-XA' } } }]);
        expect(PREFERENCES_PATH).toBe('/api/preferences');
        // The answer goes into the shell's workspace row, where WorkspaceLanguage reads it.
        expect(s.stored().locale).toBe('en-XA');
    });

    it('keeps the language when the save fails, and says so', async () => {
        for (const answer of [
            () => json(500, { error: 'boom' }),
            () => json(400, { code: 'workspace.preferences_invalid' }),
            () => Promise.reject(new Error('offline')),
        ]) {
            const s = server(answer);
            const locale = language();
            const apply = vi.fn((preference: string | null) => locale.setPreference(preference));
            const line = await chooseLanguage('en-XA', s.saver, apply);
            expect(apply).not.toHaveBeenCalled();
            expect(locale.get()).toBe('en-US');
            expect(s.stored().locale).toBeUndefined();
            expect(line === null ? null : en(line)).toMatch(/^(Couldn’t save your language\.|No answer)/);
        }
    });

    it('keeps the language when the server answers without keeping it (an older one)', async () => {
        const s = server(() => json(200, { dictation: null, roomPresence: 'shown' }));
        const apply = vi.fn();
        expect(await chooseLanguage('en-XA', s.saver, apply)).toBe(LANGUAGE_COPY.failed);
        expect(apply).not.toHaveBeenCalled();
        // Nothing reaches the shell's row, which WorkspaceLanguage follows on its own.
        expect(s.stored().locale).toBeUndefined();
    });

    it('never puts an answer that didn’t keep it into the shell row, so the language stays', async () => {
        // On en-XA, English is chosen and the server answers 200 without a locale.
        const s = server(() => json(200, { dictation: null, roomPresence: 'shown' }), 'en-XA');
        const locale = language();
        // What WorkspaceLanguage does: the app's language follows the row's saved choice.
        const follow = () => locale.setPreference(savedLanguage(s.stored()));
        follow();
        expect(locale.get()).toBe('en-XA');
        expect(await s.saver.setLocale('en-US')).toEqual({ kind: 'refused', reason: 'not-kept' });
        const line = await chooseLanguage('en-US', s.saver, (preference) => locale.setPreference(preference));
        expect(line).toBe(LANGUAGE_COPY.failed);
        follow();
        expect(s.stored().locale).toBe('en-XA');
        expect(locale.get()).toBe('en-XA');
    });

    it('Match my device clears the preference (null), then follows the device', async () => {
        const s = server((body) => json(200, { dictation: null, locale: body.locale }));
        const locale = language();
        locale.setPreference('en-XA');
        expect(locale.get()).toBe('en-XA');
        expect(await chooseLanguage(null, s.saver, (preference) => locale.setPreference(preference))).toBeNull();
        expect(s.calls[0]!.init).toEqual({ method: 'PATCH', json: { locale: null } });
        expect(s.stored().locale).toBeNull();
        expect(locale.get()).toBe('en-US');
    });

    it('says why nothing went, offline or signed out, and changes nothing', async () => {
        const outcomes: NotificationSettingsOutcome<UserPreferences>[] = [
            { kind: 'blocked', reason: 'offline' },
            { kind: 'refused', reason: 'http-401' },
            { kind: 'no-answer' },
            { kind: 'busy' },
        ];
        const said: string[] = [];
        for (const outcome of outcomes) {
            const saver: LanguageSaver = { setLocale: async () => outcome };
            const apply = vi.fn();
            const line = await chooseLanguage('en-XA', saver, apply);
            expect(apply).not.toHaveBeenCalled();
            said.push(line === null ? '' : en(line));
        }
        expect(said).toEqual([
            'Needs a connection',
            'Sign in again to do this',
            'No answer from the workspace. Check before you try again.',
            'Couldn’t save your language. It stays as it was.',
        ]);
    });
});
