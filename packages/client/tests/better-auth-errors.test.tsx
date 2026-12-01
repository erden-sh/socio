// @vitest-environment jsdom
// Better Auth's own error codes on the web (i18n/better-auth-errors.ts,
// docs/I18N.md "Better Auth's codes"): only the listed codes are translated,
// by their keys; any other shows Better Auth's English, as before. The
// sign-in screens and Settings › Profile word them in the reader's language.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import enAuthErrors from '@socio/i18n/locales/en-US/errors.auth.json';
import enCommonErrors from '@socio/i18n/locales/en-US/errors.common.json';
import enSignIn from '@socio/i18n/locales/en-US/shell.sign-in.json';
import { createReactI18n, I18nextProvider } from '@socio/i18n/react';
import { errorEntry } from '@socio/shared/api-error';
import { DEACTIVATED_MESSAGE, type AuthSession } from '@socio/shared/auth';

import { BETTER_AUTH_ERROR_KEYS, EXISTENCE_HIDING } from '../src/i18n/better-auth-errors';
import { errorText, errorTranslator } from '../src/i18n/error-text';
import { ApiError } from '../src/lib/api';
import { SignIn } from '../src/shell/SignIn';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

/**
 * es-419 for the test only: placeholders marked as such, never the
 * dictionary's, in each key's namespace. The key's dots turn to slashes, so
 * the page shows a placeholder, not what looks like a raw key
 * (tests/setup/raw-key-guard.ts).
 */
const PLACEHOLDER = (key: string) => `[es-419 placeholder] ${key.replaceAll('.', '/')}`;
const placeholders = (keys: Iterable<string>) => {
    const namespaces: Record<string, Record<string, unknown>> = {};
    for (const full of keys) {
        const { ns, key } = errorEntry(full)!;
        const parts = key.split('.');
        let node = (namespaces[ns] ??= {});
        for (const part of parts.slice(0, -1)) {
            node = (node[part] ??= {}) as Record<string, unknown>;
        }
        node[parts.at(-1)!] = PLACEHOLDER(full);
    }
    return namespaces;
};
// Every listed key, and one for a code that isn't listed: it must not be used.
const es419Errors = placeholders([...new Set(Object.values(BETTER_AUTH_ERROR_KEYS)), 'auth.ba.user_not_found']);

const instance = (locale: string) =>
    createReactI18n({
        locale,
        resources: {
            'en-US': { 'errors.auth': enAuthErrors, 'errors.common': enCommonErrors, 'shell.sign-in': enSignIn },
            'es-419': es419Errors,
        } as never,
        namespaces: ['errors.auth', 'errors.common', 'shell.sign-in'],
    });

const translatorFor = (locale: string) => {
    const i18n = instance(locale);
    return errorTranslator(i18n, i18n.t);
};

/** A Better Auth refusal as the server passes it on: its English, its code. */
const refusal = (code: string, english = `${code} in Better Auth's words`) => new ApiError(english, 400, code);

it('translates each listed code by its key, and shows its English in en-US', () => {
    for (const [code, key] of Object.entries(BETTER_AUTH_ERROR_KEYS)) {
        expect(errorText(refusal(code), 'Could not sign in.', translatorFor('es-419')), code).toBe(PLACEHOLDER(key));
        expect(errorText(refusal(code), 'Could not sign in.', translatorFor('en-US')), code).toBe(
            `${code} in Better Auth's words`,
        );
    }
});

it("shows Better Auth's English for a code that isn't listed, even where a locale has a key like its", () => {
    const translator = translatorFor('es-419');
    for (const code of ['USER_NOT_FOUND', 'SESSION_NOT_FRESH', 'VALIDATION_ERROR', 'INVALID_ORIGIN']) {
        expect(errorText(refusal(code), 'Could not sign in.', translator), code).toBe(`${code} in Better Auth's words`);
    }
    // A code from before keeps its own key: not one of Better Auth's.
    expect(errorText(new ApiError('Socio is updating.', 503, 'draining'), '', translator)).toBe('Socio is updating.');
});

it('words every code of an existence-hiding group alike, in en-US and in es-419', () => {
    for (const group of EXISTENCE_HIDING) {
        for (const locale of ['en-US', 'es-419']) {
            const translator = translatorFor(locale);
            const shown = new Set(
                group.codes.map((code) =>
                    errorText(refusal(code, 'The same English'), 'Could not sign in.', translator),
                ),
            );
            expect(shown.size, `${group.where} in ${locale}`).toBe(1);
        }
    }
});

// The screens: SignIn under a router, the reader's instance and a server that refuses.
const betterAuth: AuthSession = {
    provider: 'betterauth',
    user: null,
    methods: { passkey: true, password: true, signUp: true, emailReset: true, signInLink: false, providers: [] },
};
let answers: Record<string, [number, unknown]>;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    answers = {};
    vi.stubGlobal('fetch', async (input: string) => {
        const path = new URL(input, 'http://app.test').pathname;
        const [status, body] =
            path === '/api/auth/session' ? [200, betterAuth] : (answers[path] ?? [200, { ok: true }]);
        return Response.json(body, { status });
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});

const show = (locale: string, at: string) =>
    root.render(
        <I18nextProvider i18n={instance(locale)}>
            <MemoryRouter initialEntries={[at]}>
                <SignIn onSignedIn={() => {}} />
            </MemoryRouter>
        </I18nextProvider>,
    );
async function until(check: () => boolean) {
    for (let i = 0; i < 100; i++) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out: ${host.textContent}`);
}
const fill = (label: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
};
const alert = () => host.querySelector('[role="alert"]')?.textContent ?? '';

it.each([
    ['es-419', PLACEHOLDER('auth.ba.invalid_email_or_password')],
    ['en-US', 'Invalid email or password'],
])('words a refused password sign-in on the sign-in screen in %s', async (locale, words) => {
    answers['/api/auth/sign-in/email'] = [
        401,
        { error: 'Invalid email or password', code: 'INVALID_EMAIL_OR_PASSWORD' },
    ];
    act(() => show(locale, '/'));
    await until(() => !!host.querySelector('form'));
    act(() => fill(enSignIn.email, 'ada@example.test'));
    act(() => fill(enSignIn.password, 'not-the-password'));
    await act(async () => host.querySelector<HTMLFormElement>('form')!.requestSubmit());
    await until(() => alert() !== '');
    expect(alert()).toBe(words);
});

it.each([
    ['es-419', PLACEHOLDER('auth.ba.invalid_token')],
    ['en-US', 'Invalid token'],
])('words a link that is no longer valid on the set-password screen in %s', async (locale, words) => {
    answers['/api/auth/reset-password'] = [400, { error: 'Invalid token', code: 'INVALID_TOKEN' }];
    act(() => show(locale, '/reset-password?token=t1'));
    await until(() => !!host.querySelector('form'));
    act(() => fill(enSignIn['set-password'].new, 'correct-horse-battery'));
    act(() => fill(enSignIn['set-password'].repeat, 'correct-horse-battery'));
    await act(async () => host.querySelector<HTMLFormElement>('form')!.requestSubmit());
    await until(() => alert() !== '');
    expect(alert()).toBe(words);
});

it('keeps its own words when the two passwords differ', async () => {
    act(() => show('es-419', '/reset-password?token=t1'));
    await until(() => !!host.querySelector('form'));
    act(() => fill(enSignIn['set-password'].new, 'correct-horse-battery'));
    act(() => fill(enSignIn['set-password'].repeat, 'another-horse-battery'));
    await act(async () => host.querySelector<HTMLFormElement>('form')!.requestSubmit());
    await until(() => alert() !== '');
    expect(alert()).toBe(enSignIn['set-password'].differ);
});

it.each([
    ['es-419', PLACEHOLDER('BANNED_USER')],
    ['en-US', DEACTIVATED_MESSAGE],
])('words a deactivated account back from a link (?error=BANNED_USER) in %s', async (locale, words) => {
    act(() => show(locale, '/?error=BANNED_USER'));
    await until(() => alert() !== '');
    expect(alert()).toBe(words);
});

it("shows an unlisted Better Auth code's English on the sign-in screen, in es-419 too", async () => {
    answers['/api/auth/sign-in/email'] = [403, { error: 'Invalid origin', code: 'INVALID_ORIGIN' }];
    act(() => show('es-419', '/'));
    await until(() => !!host.querySelector('form'));
    act(() => fill(enSignIn.email, 'ada@example.test'));
    act(() => fill(enSignIn.password, 'not-the-password'));
    await act(async () => host.querySelector<HTMLFormElement>('form')!.requestSubmit());
    await until(() => alert() !== '');
    expect(alert()).toBe('Invalid origin');
});
