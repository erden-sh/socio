import { hasLanguageChoice } from '@socio/i18n/manifest';
import { PSEUDO_LOCALE } from '@socio/i18n/registry';
import type { UserPreferences } from '@socio/shared/voice/dictation';

import type { AppLocales } from '../i18n/choice';
import { settings, type Words } from '../i18n/words';
import type { NotificationSettingsOutcome } from '../sync/notification-settings';

import { BLOCK_COPY, NO_ANSWER } from './notification-settings';

// Settings' Language: the person's own language on this workspace's server,
// `preferences.locale` (`PATCH /api/preferences`), the field and request the
// web's Settings › Language uses, so the two agree. "Match my device" saves
// null. Only the locales the app may show are offered: en-US and each one
// over the coverage gate (choice.ts' `appLocales`), and en-XA in test builds
// only. With one alone the section doesn't show, as on the web. The language
// changes only once the server has saved the choice; a refusal, no answer or
// a server that didn't keep it leaves the old one, with a plain line.
//
// Hermes has no Intl.DisplayNames (Socio Mobile's Hermes check, 2026-11-27),
// so each locale's name is a key of its own (`language.names.<locale>`), said
// in the language shown. No React Native, so tests/shell runs it under Node.

/** The locales the picker offers, in the registry's order: the eligible ones, then en-XA in test builds. */
export function offeredLanguages(locales: AppLocales, testBuild: boolean): string[] {
    return testBuild ? [...locales.eligible, PSEUDO_LOCALE] : [...locales.eligible];
}

/** Whether the section shows: only with a choice to make. */
export const showsLanguagePicker = (offered: readonly string[]) => hasLanguageChoice(offered);

/** A locale's name, in the language shown. */
export const languageName = (locale: string): Words => settings(`language.names.${locale}`);

export const LANGUAGE_COPY = {
    title: settings('language.title'),
    note: settings('language.note'),
    failed: settings('language.failed'),
} as const;

/** One choice: null is "Match my device". */
export interface LanguageRow {
    readonly value: string | null;
    readonly label: Words;
    readonly testID: string;
}

/** "Match my device (currently English (United States))", then each offered locale by its name. */
export function languageRows(offered: readonly string[], deviceLocale: string): LanguageRow[] {
    return [
        {
            value: null,
            label: settings('language.match-device-currently', { language: languageName(deviceLocale) }),
            testID: 'settings-language-device',
        },
        ...offered.map((locale) => ({
            value: locale,
            label: languageName(locale),
            testID: `settings-language-${locale}`,
        })),
    ];
}

/** The saved choice in the shell's workspace row: a locale, or null (none, or Match my device). */
export function savedLanguage(preferences: UserPreferences | undefined): string | null {
    return typeof preferences?.locale === 'string' ? preferences.locale : null;
}

/** What saves the choice: the scope's `notificationSettings.setLocale`. */
export interface LanguageSaver {
    setLocale(locale: string | null): Promise<NotificationSettingsOutcome<UserPreferences>>;
}

/**
 * Saves `next` (null: Match my device), then, only once the server answered with it kept, shows it
 * (`apply`, the app's language: app-locale.ts' `setPreference`). Resolves to the line to show, or
 * null when it was saved. Never rejects.
 */
export async function chooseLanguage(
    next: string | null,
    saver: LanguageSaver,
    apply: (preference: string | null) => void,
): Promise<Words | null> {
    let outcome: NotificationSettingsOutcome<UserPreferences>;
    try {
        outcome = await saver.setLocale(next);
    } catch {
        return LANGUAGE_COPY.failed;
    }
    switch (outcome.kind) {
        case 'done':
            // The saver refuses an answer without it kept (`not-kept`); this guards any other saver.
            if (savedLanguage(outcome.value) !== next) {
                return LANGUAGE_COPY.failed;
            }
            apply(next);
            return null;
        case 'blocked':
            return BLOCK_COPY[outcome.reason];
        case 'no-answer':
            return NO_ANSWER;
        case 'refused':
            return outcome.reason === 'http-401' ? BLOCK_COPY['sign-in'] : LANGUAGE_COPY.failed;
        case 'busy':
            return LANGUAGE_COPY.failed;
    }
}
