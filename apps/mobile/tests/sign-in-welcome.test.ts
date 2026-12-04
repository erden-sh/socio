import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
    SHEET_PASSKEY_LABEL,
    SHEET_SSO_LABEL,
    sheetButtonLabel,
    WELCOME_HEADLINE,
    welcomeLine,
} from '../src/net/sign-in-copy';

import { en } from './helpers/words';

// From the 2026-11-18 parity audit (the owner, 2026-11-18): SignIn's header is the
// web's, a large Local over "Welcome back." and "Sign in to <workspace>.", while the
// ways in under it stay the app's own. Read as source: the screen
// draws on React Native, which the Node tests can't load.

const read = (file: string) => readFileSync(join(import.meta.dirname, '../src', file), 'utf8');
const web = (file: string) => readFileSync(join(import.meta.dirname, '../../../packages/client/src', file), 'utf8');

describe('the sign-in header', () => {
    const screen = read('screens/sign-in.tsx');

    it('says the web’s headline and line', () => {
        const signIn = web('shell/SignIn.tsx');
        expect(signIn).toContain("<h1>{t('shell.sign-in:welcome')}</h1>");
        // The web's words are its en-US dictionary's (shell.sign-in).
        const words = JSON.parse(
            readFileSync(new URL('../../../packages/i18n/locales/en-US/shell.sign-in.json', import.meta.url), 'utf8'),
        ) as Record<string, string>;
        expect(words.welcome).toBe('Welcome back.');
        expect(words['sign-in-to']).toBe('Sign in to {{name}}.');
        expect(en(WELCOME_HEADLINE)).toBe('Welcome back.');
        expect(en(welcomeLine('Workspace A'))).toBe('Sign in to Workspace A.');
        expect(screen).toContain('{say(WELCOME_HEADLINE)}');
        expect(screen).toContain('{say(welcomeLine(name))}');
        expect(screen).not.toContain('`Sign in to ${name}`');
    });

    it('sets the headline as an iOS onboarding heading (Title 1 bold) and the line a muted Subheadline', () => {
        expect(screen).not.toContain('WELCOME_TITLE');
        expect(screen).toMatch(/<Text accessibilityRole="header" variant="heading" className="text-center">/);
        expect(screen).toMatch(/<Text variant="subheadline" tone="muted"[^>]*testID="sign-in-welcome-line">/);
    });

    it('draws the web’s default Local at the largest size its art is sharp, as the empty state does', () => {
        expect(screen).toContain(
            '<LocalAvatar character={characterFor()} size={LOCAL_ART_MAX} testID="sign-in-local" />',
        );
    });

    it('hides the Local while the keyboard is up, so the form fits a small phone', () => {
        expect(screen).toContain('const keyboard = useKeyboardState((state) => state.isVisible);');
        expect(screen).toMatch(/\{keyboard \? null : \(\s*<LocalAvatar/);
    });

    it('keeps the app’s own ways in under it, in order', () => {
        const ids = [
            'sign-in-welcome',
            'sign-in-host',
            'sign-in-code',
            'sign-in-or',
            'sign-in-email',
            'sign-in-password',
            'sign-in-submit',
            'sign-in-forgot',
            'sign-in-invite',
            'sign-in-privacy',
        ];
        const at = ids.map((id) => screen.indexOf(`testID="${id}"`));
        for (const [index, position] of at.entries()) {
            expect(position, ids[index]).toBeGreaterThan(0);
        }
        expect([...at].sort((a, b) => a - b)).toEqual(at);
    });
});

// CB-589 (TestFlight feedback): the sheet's way in was a small gray "Continue" pill with a line
// explaining it. It is now a full-width button worded as the web's, with no explanation, and one
// "or" over the password form, as on the web.
describe('the sheet’s button', () => {
    const screen = read('screens/sign-in.tsx');
    const words = JSON.parse(
        readFileSync(new URL('../../../packages/i18n/locales/en-US/shell.sign-in.json', import.meta.url), 'utf8'),
    ) as Record<string, string>;

    it('says the web’s passkey words when the workspace has passkeys, else SSO', () => {
        expect(en(SHEET_PASSKEY_LABEL)).toBe(words.passkey);
        expect(en(sheetButtonLabel({ passkey: true }))).toBe('Sign in with a passkey');
        expect(sheetButtonLabel({ passkey: false })).toBe(SHEET_SSO_LABEL);
        expect(sheetButtonLabel(null)).toBe(SHEET_SSO_LABEL);
        expect(screen).toContain('label={say(sheetButtonLabel(manifest?.methods))}');
        expect(screen).not.toContain('label="Continue"');
    });

    it('drops the explanation under it', () => {
        expect(screen).not.toContain('secure window');
        expect(screen).not.toContain('sign-in-continue');
    });

    it('is a full-width primary button, as wide as Google’s and Apple’s', () => {
        const button = screen.slice(screen.indexOf('const sheetButton = ('), screen.indexOf('testID="sign-in-sheet"'));
        expect(button).toContain('<View className="self-stretch">');
        expect(button).not.toContain('variant=');
    });

    it('lists a passkey above Google and Apple and SSO under them, as the web does', () => {
        const passkey = screen.indexOf('{sheet && sheetFirst ? sheetButton : null}');
        const social = screen.indexOf('<SocialButtons');
        const sso = screen.indexOf('{sheet && !sheetFirst ? sheetButton : null}');
        expect(passkey).toBeGreaterThan(0);
        expect(passkey).toBeLessThan(social);
        expect(sso).toBeGreaterThan(social);
        expect(screen).toContain('const sheetFirst = manifest?.methods.passkey === true;');
    });

    it('has one "or", between the buttons and the password form', () => {
        expect(screen).not.toContain('or sign in with your password');
        expect(screen).not.toContain('sign-in-social-or');
        expect(screen.match(/\{say\(gettingIn\('sign-in\.or'\)\)\}/g)).toHaveLength(1);
        expect(en({ key: 'app.getting-in:sign-in.or' })).toBe('or');
        expect(screen).toContain('{buttonsAbove && password ? (');
        expect(screen).toContain('const buttonsAbove = sheet || social.length > 0 || channel !== null;');
    });
});
