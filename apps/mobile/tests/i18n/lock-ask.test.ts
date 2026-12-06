import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';

import { LEASE_LOCK_MS } from '../../src/data/lease';
import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { say, SETTINGS, SHELL, type Translate, type Words } from '../../src/i18n/words';
import { ASK_COPY, settingsRow } from '../../src/push/permission-ask';
import { lockCopy, SIGN_IN_LINE } from '../../src/shell/session';

// Mobile i18n wave 9: the lock screen and the notification ask. The lock screen's heading and
// lines say `app.shell`'s `lock.*` and its button the Expired banner's Sign in; the ask's
// explanation says `app.settings`' `notifications.ask-title` and `notifications.allow`, Settings'
// "Turn on notifications" note as its body and the frame's Not now. The words the phone already
// had stay one key each, so they are translated once. As in the earlier waves the tests run under
// Node: a screen "renders" as its copy said through the app's own i18next instance, and its source
// is read for English left in it.

const locales = join(import.meta.dirname, '../../../../packages/i18n/locales');
const src = join(import.meta.dirname, '../../src');

const read = (locale: string, ns: string) =>
    JSON.parse(readFileSync(join(locales, locale, `${ns}.json`), 'utf8')) as Dictionary;

/** A dotted key's words in a dictionary, or undefined. */
function leaf(dictionary: Dictionary, key: string): string | undefined {
    let at: Dictionary | string | undefined = dictionary;
    for (const part of key.split('.')) {
        at = typeof at === 'object' ? (at[part] as Dictionary | string | undefined) : undefined;
    }
    return typeof at === 'string' ? at : undefined;
}

const translate = (locale: string, bundled = BUNDLED): Translate => {
    const { i18n } = createAppI18n(locale, bundled);
    return (key, options) => i18n.t(key, options as never) as unknown as string;
};
const en = translate('en-US');

// ----- Fixtures -----

const T0 = Date.UTC(2026, 10, 2, 9, 0, 0);
const WIPE_AT = T0 + 60 * 86_400_000;
const row = {
    origin: 'https://brain.example.test',
    name: 'Acme',
    state: 'ready',
    createdAt: T0,
    lastContact: T0,
    leaseLockedAt: null,
};
/** A day as en-US's `toLocaleDateString` said the lock's date before, in the phone's zone. */
const englishDate = (ms: number) =>
    new Date(ms).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

const ended = lockCopy(row);
const leased = lockCopy({ ...row, leaseLockedAt: T0 + LEASE_LOCK_MS });
const unnamed = lockCopy({ ...row, name: ' ' });

const LOCK_LINES: readonly Words[] = [ended.title, ended.body, leased.body, unnamed.title, SIGN_IN_LINE];
const ASK_LINES: readonly Words[] = [ASK_COPY.title, ASK_COPY.body, ASK_COPY.allow, ASK_COPY.notNow];
const SURFACES = [...LOCK_LINES, ...ASK_LINES];

describe('the lock screen and the notification ask in another language', () => {
    // en-XA is made from en-US, so every line said in it shows whether it went through a key.
    const t = translate('en-XA');
    it('en-XA: every line is said, with no raw key and no English left', () => {
        const offenders: string[] = [];
        for (const line of SURFACES) {
            const english = say(en, line);
            const words = say(t, line);
            const raw = [SHELL, SETTINGS].some((ns) => words.includes(`${ns}:`));
            if (raw || !words.startsWith('[') || words === english || /\{\{|\}\}/.test(words)) {
                offenders.push(`${line.key}: ${words}`);
            }
        }
        expect(offenders).toEqual([]);
        // The workspace's name is data: it shows as it is inside the pseudo words.
        expect(say(t, ended.title)).toContain('Acme');
        expect(say(t, unnamed.title)).toContain('brain.example.test');
    });

    it('says the erase date with the locale’s own date words', () => {
        const spanish = translate('es-419');
        const date = new Date(WIPE_AT).toLocaleDateString('es-419', {
            month: 'long',
            day: 'numeric',
            year: 'numeric',
        });
        expect(say(spanish, leased.body)).toContain(date);
        expect(date).not.toContain('January');
    });
});

describe('the English the screens said before', () => {
    it('says the lock screen word for word, in en-US', () => {
        expect(say(en, ended.title)).toBe('Sign in to see Acme');
        expect(say(en, unnamed.title)).toBe('Sign in to see brain.example.test');
        expect(say(en, ended.body)).toBe(
            'You were signed out. Everything on this phone is kept until you sign in again.',
        );
        // The erase date is said in the phone's zone (January 1, 2027 in UTC; December 31 in Honolulu).
        expect(say(en, leased.body)).toBe(`Sign in by ${englishDate(WIPE_AT)} or this phone’s copy is erased.`);
        expect(say(en, SIGN_IN_LINE)).toBe('Sign in');
    });

    it('says the notification ask word for word, in en-US', () => {
        expect(ASK_LINES.map((line) => say(en, line))).toEqual([
            'Turn on notifications?',
            'Get told when someone mentions you, a socio replies in a room, or a socio sends a report.',
            'Allow',
            'Not now',
        ]);
    });
});

describe('the keys the phone already had', () => {
    it('keeps one key for each line the lock and the ask share with another surface', () => {
        // The lock's button is the Expired banner's; the ask's body is Settings' row's note.
        expect(SIGN_IN_LINE).toEqual({ key: 'app.shell:banners.sign-in' });
        expect(ASK_COPY.body).toEqual({ key: 'app.settings:notifications.turn-on-note' });
        expect(settingsRow('available', 'undetermined')).toMatchObject({ subtitle: ASK_COPY.body });
        expect(ASK_COPY.notNow).toEqual({ key: 'app.shell:actions.not-now' });
    });

    it('fails when a key the lock or the ask says leaves en-US', () => {
        const missing = SURFACES.filter((line) => {
            const [ns = '', key = ''] = line.key.split(':');
            return leaf(read('en-US', ns), key) === undefined;
        }).map((line) => line.key);
        expect(missing).toEqual([]);
        expect(new Set(SURFACES.map((line) => line.key)).size).toBe(8);
    });
});

/** A sparse es-419, as an exported translation might be, built here: the repository has none yet. */
const SPARSE_SPANISH = {
    [SHELL]: { lock: { title: 'Inicia sesión para ver {{name}}' } },
    [SETTINGS]: { notifications: { allow: 'Permitir' } },
};

describe('a key a language lacks', () => {
    it('falls back to en-US’s words, never the key', () => {
        const t = translate('es-419', { ...BUNDLED, 'es-419': SPARSE_SPANISH as Record<string, Dictionary> });
        expect(say(t, ended.title)).toBe('Inicia sesión para ver Acme');
        expect(say(t, ended.body)).toBe(
            'You were signed out. Everything on this phone is kept until you sign in again.',
        );
        expect(say(t, SIGN_IN_LINE)).toBe('Sign in');
        expect(say(t, ASK_COPY.allow)).toBe('Permitir');
        expect(say(t, ASK_COPY.title)).toBe('Turn on notifications?');
        expect(say(t, ASK_COPY.notNow)).toBe('Not now');
    });
});

const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const ENGLISH_PATTERNS = [
    /\b(?:label|accessibilityLabel|accessibilityHint|hint|placeholder|title|caption|headline|line|subtitle|error)="[^"]*[A-Za-z]{2}[^"]*"/g,
    /\b(?:label|title|text|body|allow|notNow|headline|placeholder|accessibilityHint|accessibilityLabel|subtitle|caption|promptMessage|cancelLabel|fallbackLabel): ['`][^'`]*[A-Za-z]{2}[^'`]*['`]/g,
    />\s*[A-Z][a-z][^<>{}();=]*</g,
    />\s*[a-z]{2,}\s*</g,
    /`[A-Z][a-z]+ [^`]*\$\{/g,
    /\{'[^']*[A-Za-z]{2}[^']*'\}/g,
    /Alert\.alert\(\s*'/g,
];

describe('the source', () => {
    it('keeps no English of its own in the lock screen, the ask, or their copy', () => {
        const offenders: string[] = [];
        const files = [
            'screens/lock.tsx',
            'screens/notification-ask.tsx',
            'screens/notification-permission-row.tsx',
            'shell/session.ts',
            'push/permission-ask.ts',
        ];
        for (const file of files) {
            const code = withoutComments(readFileSync(join(src, file), 'utf8'));
            for (const pattern of ENGLISH_PATTERNS) {
                for (const match of code.matchAll(pattern)) {
                    offenders.push(`${file}: ${match[0].trim()}`);
                }
            }
            const strings = code.match(/'[A-Z][a-z]+[ ,.:!?…][^']*'/g) ?? [];
            offenders.push(...strings.map((found) => `${file}: ${found}`));
        }
        expect(offenders).toEqual([]);
    });

    it('drops the English twins and their TODOs', () => {
        const session = readFileSync(join(src, 'shell/session.ts'), 'utf8');
        const ask = readFileSync(join(src, 'push/permission-ask.ts'), 'utf8');
        expect(session).not.toMatch(/SIGN_IN_AGAIN|lockDate|toLocaleDateString|TODO\(i18n wave lock\)/);
        expect(ask).not.toMatch(/ASK_TEXT|TODO\(i18n wave notification ask\)/);
        expect(readFileSync(join(src, 'push/index.ts'), 'utf8')).not.toContain('ASK_TEXT');
        expect(readFileSync(join(src, 'screens/lock.tsx'), 'utf8')).toContain('label={say(SIGN_IN_LINE)}');
    });

    it('passes no English to the phone’s own authentication prompt anywhere in the app', () => {
        const offenders: string[] = [];
        const walk = (dir: string) => {
            for (const entry of readdirSync(dir, { withFileTypes: true })) {
                const at = join(dir, entry.name);
                if (entry.isDirectory()) {
                    walk(at);
                } else if (/\.tsx?$/.test(entry.name)) {
                    const code = withoutComments(readFileSync(at, 'utf8'));
                    for (const match of code.matchAll(
                        /\b(?:promptMessage|cancelLabel|fallbackLabel):\s*['"`][^'"`]*[A-Za-z]{2}/g,
                    )) {
                        offenders.push(`${at}: ${match[0]}`);
                    }
                }
            }
        };
        walk(src);
        expect(offenders).toEqual([]);
    });
});
