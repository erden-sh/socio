import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { DEACTIVATED_KEY, DEACTIVATED_MESSAGE } from '@socio/shared/auth';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { GETTING_IN, say, type Translate, type Words } from '../../src/i18n/words';
import {
    accountLabel,
    accountLine,
    claimLine,
    countdownLabel,
    countdownSpoken,
    digitsLabel,
    otherAccountLine,
    otherAccountQuestion,
    switchAccountLabel,
} from '../../src/net/add-device';
import { ADDRESS_COPY, FIRST_SCREEN_COPY, wayLabel } from '../../src/net/first-screen';
import { joinQuestion, passwordRuleLine, sameNameWarning, setPasswordLine } from '../../src/net/invite';
import { PRIVACY_FOOTER } from '../../src/net/legal-links';
import type { ProbeProblem } from '../../src/net/probe';
import { probeCopy } from '../../src/net/probe-copy';
import { SCAN_COPY } from '../../src/net/qr-scan';
import type { SignInProblem, SignInProblemKind } from '../../src/net/sign-in';
import {
    codeButtonLabel,
    codeEmailHint,
    codeRequestLine,
    codeSentLine,
    codeStepTitle,
    codeWrongLine,
    readCodeField,
    sendAgainLabel,
} from '../../src/net/sign-in-codes';
import {
    otherPersonCopy,
    sheetButtonLabel,
    signInCopy,
    signInFooter,
    tooManyTries,
    UNFINISHED,
    WELCOME_HEADLINE,
    welcomeLine,
} from '../../src/net/sign-in-copy';
import {
    continueWith,
    nativeFailedLine,
    nativeUnavailableLine,
    sendNewCodeLabel,
    socialCodeSentLine,
    socialCodeWhyLine,
    socialCodeWrongLine,
    socialProblemLine,
    socialSignInLine,
} from '../../src/net/social-copy';
import type { SocialProblemKind } from '../../src/net/social-sign-in';

// Mobile i18n wave 2: the getting-in screens (Add workspace, the address and its probe, the QR
// scanner, sign-in with a password, a code, Google or Apple, the system sheet, Add a device and an
// invite) say every line through `app.getting-in` (and shared's `common:deactivated`). The tests run
// under Node, which can't draw React Native, so a screen "renders" here as its copy tables and view
// models said through the app's own i18next instance, and its source is read for English left in it.

const locales = join(import.meta.dirname, '../../../../packages/i18n/locales');
const src = join(import.meta.dirname, '../../src');

const read = (locale: string, ns: string) =>
    JSON.parse(readFileSync(join(locales, locale, `${ns}.json`), 'utf8')) as Dictionary;

/** Every leaf of a dictionary, as its dotted key. */
function leaves(dictionary: Dictionary, prefix = ''): Map<string, string> {
    const found = new Map<string, string>();
    for (const [key, value] of Object.entries(dictionary)) {
        const at = prefix === '' ? key : `${prefix}.${key}`;
        if (typeof value === 'string') {
            found.set(at, value);
        } else {
            for (const [deep, words] of leaves(value, at)) {
                found.set(deep, words);
            }
        }
    }
    return found;
}

const ENGLISH = leaves(read('en-US', GETTING_IN));
const SPANISH = leaves(read('es-419', GETTING_IN));

const PLURALS = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

/** A leaf key as a line: its base, context and a count when it is a plural form. */
function lineOf(leaf: string): Words {
    const [base = '', ...rest] = leaf.split('_');
    const plural = rest.length > 0 && PLURALS.has(rest.at(-1)!) ? rest.pop() : undefined;
    const values: Record<string, string | number> = {
        name: 'Acme',
        host: 'acme.example.test',
        email: 'ada@example.test',
        provider: 'Google',
        workspace: 'Acme',
        current: 'ada@example.test',
        next: 'ben@example.test',
        title: 'Acme',
        detail: 'acme.example.test',
        clock: '1:42',
        first: '9 0 7',
        second: '1 5 3',
        minutes: '1',
        seconds: '42',
        time: '1:42',
    };
    if (plural !== undefined) {
        values.count = plural === 'one' ? 1 : 3;
    }
    if (rest.length > 0) {
        values.context = rest.join('_');
    }
    return { key: `${GETTING_IN}:${base}`, values };
}

const problem = (kind: SignInProblemKind): SignInProblem =>
    kind === 'rate-limited'
        ? { kind, status: 429, code: null, retryAfterSeconds: 42 }
        : ({ kind, status: 400, code: null } as SignInProblem);

const PROBE_PROBLEMS: readonly ProbeProblem[] = [
    'empty',
    'unreadable',
    'scheme',
    'userinfo',
    'insecure',
    'port',
    'unreachable',
    'server-error',
    'unrecognized-host',
    'not-socio',
    'redirect-twice',
    'redirect-path',
    'redirect-insecure',
    'redirect-invalid',
    'server-outdated',
];

const SIGN_IN_KINDS: readonly SignInProblemKind[] = [
    'wrong-credentials',
    'deactivated',
    'method-off',
    'password-disabled',
    'rate-limited',
    'invalid-email',
    'email-not-verified',
    'unreachable',
    'not-signed-in',
    'workspace-changed',
    'code-invalid',
    'code-expired',
    'wrong-variant',
    'not-authorized',
    'sheet-off',
    'sheet-denied',
    'too-many-tries',
    'server-error',
    'unknown',
];

const SOCIAL_KINDS: readonly SocialProblemKind[] = [
    'not-authorized',
    'method-off',
    'deactivated',
    'invalid-token',
    'nonce-invalid',
    'not-linked',
    'already-linked-other',
    'last-method',
    'rate-limited',
    'provider-unavailable',
    'unreachable',
    'server-error',
    'unknown',
];

/** What the getting-in screens say, from their copy tables and view models. */
const SURFACES: readonly Words[] = [
    // Add workspace, the address and its probe, the Privacy Policy link.
    FIRST_SCREEN_COPY.title,
    FIRST_SCREEN_COPY.lead,
    FIRST_SCREEN_COPY.checking,
    FIRST_SCREEN_COPY.failure,
    FIRST_SCREEN_COPY.diagnostics,
    ...FIRST_SCREEN_COPY.ways.flatMap((way) => [way.title, way.detail, wayLabel(way)]),
    ADDRESS_COPY.title,
    ADDRESS_COPY.lead,
    ADDRESS_COPY.label,
    ...PROBE_PROBLEMS.map(probeCopy),
    PRIVACY_FOOTER.label,
    PRIVACY_FOOTER.hint,
    // The QR scanner.
    ...Object.values(SCAN_COPY),
    // Sign-in.
    WELCOME_HEADLINE,
    welcomeLine('Acme'),
    sheetButtonLabel({ passkey: true }),
    sheetButtonLabel(null),
    signInFooter(null, true).newcomer,
    UNFINISHED,
    tooManyTries(null),
    tooManyTries(1),
    tooManyTries(42),
    tooManyTries(600),
    ...SIGN_IN_KINDS.map((kind) => signInCopy(problem(kind)).message),
    ...[null, 0, 1, 3].flatMap((unsent) => Object.values(otherPersonCopy(unsent))),
    // Sign-in codes.
    ...(['email', 'telegram'] as const).flatMap((channel) => [
        codeButtonLabel(channel),
        codeEmailHint(channel),
        codeStepTitle(channel),
        codeSentLine(channel, 'ada@example.test'),
    ]),
    sendAgainLabel(42),
    sendAgainLabel(1),
    sendAgainLabel(0),
    codeWrongLine(1),
    codeWrongLine(4),
    codeWrongLine(5),
    readCodeField('ABCD-EFG0').hint!,
    readCodeField('ABCD-EFGHJ').hint!,
    codeRequestLine({ kind: 'rate-limited', status: 429, retryAfterSeconds: null }),
    codeRequestLine({ kind: 'rate-limited', status: 429, retryAfterSeconds: 120 }),
    // Google and Apple, and the emailed code.
    ...(['google', 'apple'] as const).flatMap((provider) => [
        continueWith(provider),
        nativeFailedLine(provider),
        nativeUnavailableLine(provider),
        socialCodeWhyLine(provider),
        ...SIGN_IN_KINDS.map((kind) => socialSignInLine(provider, problem(kind))),
        ...SOCIAL_KINDS.flatMap((kind) =>
            (['signin', 'link', 'unlink'] as const).map((during) =>
                socialProblemLine(provider, { kind, status: 400, code: null }, during),
            ),
        ),
    ]),
    socialCodeSentLine('a•••@example.test'),
    socialCodeWrongLine(1),
    socialCodeWrongLine(4),
    sendNewCodeLabel(25),
    sendNewCodeLabel(0),
    // Add a device.
    otherAccountQuestion('Acme', null, 'ben@example.test'),
    otherAccountQuestion('Acme', 'ada@example.test', 'ben@example.test'),
    ...[null, 0, 1, 3].map(otherAccountLine),
    switchAccountLabel('ben@example.test'),
    digitsLabel('907153'),
    accountLine({ name: 'Ada', email: 'ada@example.test' }),
    accountLabel({ name: 'Ada', email: 'ada@example.test' }),
    accountLabel({ name: '', email: 'ada@example.test' }),
    countdownLabel(102),
    ...[0, 1, 42, 60, 102, 120].map(countdownSpoken),
    claimLine({ kind: 'code-used', status: 400 }),
    claimLine({ kind: 'wrong-variant', status: 400 }),
    // An invite.
    joinQuestion('Acme', 'acme.example.test'),
    sameNameWarning('Acme', null),
    sameNameWarning('Acme', 'acme.example.test'),
    passwordRuleLine('too-short'),
    passwordRuleLine('too-long'),
    passwordRuleLine('differ'),
    setPasswordLine({ kind: 'rate-limited', status: 429, retryAfterSeconds: 42 }).line,
];

/** Every leaf key, as a line, so a key only a screen names is said too. */
const EVERY_KEY: readonly Words[] = [...ENGLISH.keys()].map(lineOf);

const translate = (locale: string, bundled = BUNDLED): Translate => {
    const { i18n } = createAppI18n(locale, bundled);
    return (key, options) => i18n.t(key, options as never) as unknown as string;
};
const en = translate('en-US');

/**
 * Lines whose Spanish is the English: no words of their own (a name and an email, a title and its
 * line), a count with the unit's symbol, the example address.
 */
const SAME_IN_SPANISH = new Set([
    'Ada · ada@example.test',
    'Acme · ada@example.test',
    'ada@example.test',
    'Acme. acme.example.test',
    'brain.example.com',
]);

describe('the getting-in screens in another language', () => {
    for (const locale of ['es-419', 'en-XA'] as const) {
        const t = translate(locale);
        it(`${locale}: every line is said, with no raw key and no English left`, () => {
            expect(SURFACES.findIndex((line) => line === undefined)).toBe(-1);
            const offenders: string[] = [];
            for (const line of [...SURFACES, ...EVERY_KEY]) {
                const english = say(en, line);
                const words = say(t, line);
                const raw = words.includes(`${GETTING_IN}:`) || words.includes('common:') || words === line.key;
                const left =
                    locale === 'en-XA'
                        ? !words.startsWith('[') || words === english
                        : words === english && !SAME_IN_SPANISH.has(english);
                const unfilled = /\{\{|\}\}/.test(words);
                if (raw || left || unfilled) {
                    offenders.push(`${line.key} ${JSON.stringify(line.values ?? {})}: ${words}`);
                }
            }
            expect(offenders).toEqual([]);
        });
    }

    it('es-419 has every en-US key, Spanish plurals (one, many, other) and the same variables', () => {
        const variables = (words: string) => [...words.matchAll(/\{\{\s*([\w.]+)/g)].map((match) => match[1]).sort();
        const bases = new Set<string>();
        for (const [key, words] of ENGLISH) {
            const plural = key.match(/^(.*)_(one|other)$/);
            if (plural) {
                bases.add(plural[1]!);
                continue;
            }
            expect(SPANISH.get(key), key).toBeDefined();
            expect(variables(SPANISH.get(key)!), key).toEqual(variables(words));
        }
        for (const base of bases) {
            for (const form of ['one', 'many', 'other']) {
                const spanish = SPANISH.get(`${base}_${form}`);
                expect(spanish, `${base}_${form}`).toBeDefined();
                expect(variables(spanish!), `${base}_${form}`).toEqual(variables(ENGLISH.get(`${base}_other`)!));
            }
        }
    });

    it('formats counts through Intl, in the language’s own digits and separators', () => {
        const spanish = translate('es-419');
        expect(say(spanish, tooManyTries(42))).toBe('Demasiados intentos. Espera 42 segundos y vuelve a intentarlo.');
        expect(say(spanish, codeWrongLine(4))).toBe('Ese código no es correcto. Te queda 1 intento.');
        expect(say(spanish, countdownSpoken(102))).toBe('Vence en 1 minuto y 42 segundos');
        expect(say(en, countdownSpoken(102))).toBe('Expires in 1 minute 42 seconds');
    });
});

describe('a key a language lacks', () => {
    it('falls back to en-US’s words, never the key', () => {
        const spanish = JSON.parse(JSON.stringify(BUNDLED['es-419'])) as Record<string, Dictionary>;
        const probe = spanish[GETTING_IN]!.probe as Record<string, string>;
        delete probe['not-socio'];
        const t = translate('es-419', { ...BUNDLED, 'es-419': spanish });
        expect(say(t, probeCopy('not-socio'))).toBe("This address doesn't lead to a Socio workspace.");
        // The rest is still Spanish.
        expect(say(t, probeCopy('empty'))).toBe('Ingresa la dirección de tu espacio de trabajo.');
    });
});

describe('the shared deactivated line', () => {
    it('is translated once, in common, and its en-US words are shared’s English', () => {
        expect(DEACTIVATED_KEY).toBe('common:deactivated');
        expect(say(en, { key: DEACTIVATED_KEY })).toBe(DEACTIVATED_MESSAGE);
        expect(say(translate('es-419'), { key: DEACTIVATED_KEY })).not.toBe(DEACTIVATED_MESSAGE);
        expect(signInCopy(problem('deactivated')).message).toEqual({ key: DEACTIVATED_KEY });
    });
});

/** The getting-in screens and the copy and view models they draw from. */
const SCREENS = [
    'screens/add-workspace.tsx',
    'screens/first-screen-parts.tsx',
    'screens/workspace-address.tsx',
    'screens/confirm-workspace.tsx',
    'screens/legal-links.tsx',
    'screens/scan-qr.tsx',
    'screens/sign-in.tsx',
    'screens/sheet-sign-in.tsx',
    'screens/sign-in-code.tsx',
    'screens/social-code.tsx',
    'screens/social-buttons.tsx',
    'screens/add-device.tsx',
    'screens/invite.tsx',
];

const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('the getting-in screens’ source', () => {
    it('keeps no English of its own: every label, hint and line is a key', () => {
        const offenders: string[] = [];
        for (const file of SCREENS) {
            let code = withoutComments(readFileSync(join(src, file), 'utf8'));
            if (file === 'screens/legal-links.tsx') {
                // Settings' Legal section stays English for now; only the Privacy Policy link is getting-in.
                code = code.slice(code.indexOf('export function PrivacyLink'));
            }
            const patterns = [
                /\b(?:label|accessibilityLabel|accessibilityHint|hint|placeholder|title|error)="[^"]*[A-Za-z]{2}[^"]*"/g,
                /\blabel: '[^']*[A-Za-z]{2}[^']*'/g,
                />\s*[A-Z][a-z][^<>{}();=]*</g,
                /`[A-Z][a-z]+ [^`]*\$\{/g,
                /\{'[A-Z][a-z][^']*'\}/g,
            ];
            for (const pattern of patterns) {
                for (const match of code.matchAll(pattern)) {
                    offenders.push(`${file}: ${match[0].trim()}`);
                }
            }
        }
        expect(offenders).toEqual([]);
    });

    it('names only keys en-US has', () => {
        const files: string[] = [];
        const walk = (dir: string) => {
            for (const entry of readdirSync(dir, { withFileTypes: true })) {
                const at = join(dir, entry.name);
                if (entry.isDirectory()) {
                    walk(at);
                } else if (/\.tsx?$/.test(entry.name)) {
                    files.push(at);
                }
            }
        };
        walk(src);
        const named = new Set<string>();
        for (const file of files) {
            const code = readFileSync(file, 'utf8');
            for (const match of code.matchAll(/gettingIn\('([^']+)'/g)) {
                named.add(match[1]!);
            }
            for (const match of code.matchAll(/'app\.getting-in:([^']+)'/g)) {
                named.add(match[1]!);
            }
        }
        expect(named.size).toBeGreaterThan(100);
        const missing = [...named].filter(
            (key) => !ENGLISH.has(key) && ![...ENGLISH.keys()].some((leaf) => leaf.startsWith(`${key}_`)),
        );
        expect(missing).toEqual([]);
    });
});
