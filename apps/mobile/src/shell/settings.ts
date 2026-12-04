import type { Appearance } from '../data/registry';
import { settings, type Words } from '../i18n/words';

// Settings' words and rows: a big
// title with a line under it, as the web's settings page; Appearance (Light,
// Dark or System, then haptics); the person's name, read-only; the open
// workspace's local cache with Clear cache; Advanced mode; and "Everything
// else", the workspace's settings on the web. Every line is a key of
// `app.settings` (words.ts), said by the screen; the person's name and email
// are data, as they are. No React Native, so tests/shell runs it under Node.

export type SettingKey = 'haptics' | 'advanced';

export interface SwitchRow {
    readonly key: SettingKey;
    readonly title: Words;
    readonly subtitle: Words;
    readonly testID: string;
}

export const HAPTICS_ROW: SwitchRow = {
    key: 'haptics',
    title: settings('feedback.haptics'),
    subtitle: settings('feedback.haptics-note'),
    testID: 'settings-haptics',
};

/** Haptics' group, under Appearance. */
export const FEEDBACK_TITLE = settings('feedback.title');

export const ADVANCED_ROW: SwitchRow = {
    key: 'advanced',
    title: settings('advanced.mode'),
    subtitle: settings('advanced.mode-note'),
    testID: 'settings-advanced',
};

/** Advanced mode's section. */
export const ADVANCED_TITLE = settings('advanced.title');

/** The local cache row's line: its size once it has been measured. */
export function cacheLine(bytes: number | null): Words {
    return bytes === null ? MEASURING : settings('cache.size', { size: bytes });
}

/** A size not measured yet. */
export const MEASURING = settings('cache.measuring');

/** The local cache section's words: its title, its row, Clear cache, and what it says under its row. */
export const CACHE_COPY = {
    title: settings('cache.title'),
    workspace: settings('cache.workspace'),
    clear: settings('cache.clear'),
    note: settings('cache.note'),
} as const;

/** The local cache row's name for screen readers, with its line. */
export const cacheLabel = (bytes: number | null): Words => settings('cache.label', { line: cacheLine(bytes) });

/** The question before Clear cache. */
export const CLEAR_CACHE_QUESTION = {
    title: settings('cache.question.title'),
    message: settings('cache.question.message'),
    cancel: settings('cache.question.cancel'),
    confirm: settings('cache.question.confirm'),
} as const;

/** What shows when Clear cache didn't finish. */
export const CLEAR_CACHE_FAILED = settings('cache.failed');

/** The page's heading, as the web's settings page has one: a title and a line under it. */
export const SETTINGS_HEADING = {
    title: settings('title'),
    description: settings('description'),
} as const;

/** Appearance's choices, in order: Light, Dark or System. */
export const APPEARANCE_CHOICES: readonly {
    readonly value: Appearance;
    readonly label: Words;
    readonly testID: string;
}[] = [
    { value: 'light', label: settings('appearance.light'), testID: 'settings-appearance-light' },
    { value: 'dark', label: settings('appearance.dark'), testID: 'settings-appearance-dark' },
    { value: 'system', label: settings('appearance.system'), testID: 'settings-appearance-system' },
];

export const APPEARANCE_TITLE = settings('appearance.title');
export const APPEARANCE_HINT = settings('appearance.hint');

/** The Appearance choice's label for screen readers: the group's name, the choice and its place. */
export function appearanceLabel(choice: Appearance): Words {
    const index = APPEARANCE_CHOICES.findIndex((item) => item.value === choice);
    const item = APPEARANCE_CHOICES[index]!;
    return settings('appearance.label', {
        group: APPEARANCE_TITLE,
        choice: item.label,
        position: index + 1,
        total: APPEARANCE_CHOICES.length,
    });
}

/** Account: the person's name in the open workspace, read-only here. */
export interface AccountRow {
    readonly name: string;
    readonly email: string | null;
    readonly accessibilityLabel: Words;
}

export const ACCOUNT_TITLE = settings('account.title');
/** Said under the name: it changes on the web, until the app saves it. */
export const ACCOUNT_NOTE = settings('account.note');

/** The person's row, from the account view's name and email; null before either is known. */
export function accountRow(person: { readonly name: string | null; readonly email: string | null }): AccountRow | null {
    const name = person.name?.trim() || null;
    const email = person.email?.trim() || null;
    const shown = name ?? email;
    if (shown === null) {
        return null;
    }
    return {
        name: shown,
        email: name === null ? null : email,
        accessibilityLabel:
            name === null || email === null
                ? settings('account.label', { name: shown })
                : settings('account.label', { name: shown, email, context: 'email' }),
    };
}

/** The build footer's words: what a tap does, and what it says once it copied. */
export const BUILD_COPY = {
    hint: settings('build.copy-hint'),
    copied: settings('build.copied'),
} as const;

/** "Everything else links to the web's settings": the workspace's /settings in the browser. */
export const WEB_SETTINGS_ROW = {
    section: settings('web.title'),
    title: settings('web.row'),
    subtitle: settings('web.row-note'),
    hint: settings('web.hint'),
    href: '/settings',
    testID: 'settings-web',
} as const;
