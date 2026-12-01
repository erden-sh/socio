// @vitest-environment jsdom
// The website's email code after a Google or Apple sign-in at a domain the
// provider isn't the authority for: six boxes that send on the last digit
// or a paste, a new code, and a way back; refusals in the page's own words.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { AuthSession } from '@socio/shared/auth';

import { SignIn } from '../src/shell/SignIn';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const CHALLENGE = 'c'.repeat(43);
let host: HTMLDivElement;
let root: Root;
let requests: { path: string; method: string; search: string; body?: unknown }[];
/** The code check's answer: signed in, or a refusal. */
let verdict: { status: number; body: unknown };
const session: AuthSession = {
    provider: 'betterauth',
    user: null,
    methods: {
        passkey: false,
        password: true,
        signUp: false,
        emailReset: false,
        signInLink: false,
        providers: [],
        social: ['google'],
    },
};

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    requests = [];
    verdict = { status: 200, body: { next: '/spaces/1' } };
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const url = new URL(input, 'http://app.test');
        const method = init?.method ?? 'GET';
        requests.push({
            path: url.pathname,
            method,
            search: url.search,
            ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        const answer = (status: number, body: unknown) =>
            new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
        if (url.pathname === '/api/auth/session') {
            return answer(200, session);
        }
        if (url.pathname === '/api/auth/web/social/code' && method === 'GET') {
            return answer(200, { provider: 'google', email: 'a•••@example.com', expiresAt: new Date().toISOString() });
        }
        if (url.pathname === '/api/auth/web/social/code') {
            return answer(verdict.status, verdict.body);
        }
        if (url.pathname === '/api/auth/web/social/code/resend') {
            return answer(200, { provider: 'google', email: 'a•••@example.com', expiresAt: new Date().toISOString() });
        }
        return answer(200, { ok: true });
    });
    // jsdom has no layout: input-otp looks for a password manager's badge with it.
    document.elementFromPoint ??= () => null;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});

async function until(check: () => boolean) {
    for (let i = 0; i < 200; i++) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out: ${host.textContent}`);
}
const show = (search = `?social_code=${CHALLENGE}`) =>
    act(() =>
        root.render(
            <MemoryRouter initialEntries={[`/${search}`]}>
                <SignIn session={{ provider: session.provider, methods: session.methods! }} onSignedIn={() => {}} />
            </MemoryRouter>,
        ),
    );
const input = () => host.querySelector<HTMLInputElement>('input[aria-label="Code from the email"]');
const type = (value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input()!, value);
    input()!.dispatchEvent(new Event('input', { bubbles: true }));
};
const paste = (text: string) => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { getData: () => text } });
    input()!.dispatchEvent(event);
};
const button = (label: string) =>
    [...host.querySelectorAll('button')].find((entry) => entry.textContent?.trim() === label);
const checks = () => requests.filter((entry) => entry.path === '/api/auth/web/social/code' && entry.method === 'POST');

it('says where the code went, with the address redacted, and has no submit button', async () => {
    await show();
    await until(() => !!host.textContent?.includes('a•••@example.com'));
    expect(host.textContent).toContain('Check your email');
    expect(host.textContent).toContain('We sent a code to the email on your account, a•••@example.com.');
    expect(requests.find((entry) => entry.path === '/api/auth/web/social/code')?.search).toBe(
        `?challenge=${CHALLENGE}`,
    );
    expect(input()!.getAttribute('autocomplete')).toBe('one-time-code');
    expect(host.querySelectorAll('[data-slot="input-otp-slot"]')).toHaveLength(6);
    expect(host.querySelector('button[type="submit"]')).toBeNull();
    expect(button('Send a new code')).toBeTruthy();
    expect(button('Sign in another way')).toBeTruthy();
    // The sign-in page's brand panel stands beside it on wide screens (hidden below lg).
    const panel = host.querySelector('[data-slot="sign-in-panel"]')!;
    expect(panel.classList).toContain('hidden');
    expect(panel.classList).toContain('lg:flex');
    expect(host.querySelector('main')!.classList).toContain('w-full');
    // Its buttons center their words like every button on the sign-in page.
    for (const label of ['Send a new code', 'Sign in another way']) {
        expect(button(label)!.classList).toContain('justify-center');
        expect(button(label)!.closest('div')!.className).not.toContain('justify-between');
    }
});

it('sends the code on the sixth digit, once, then goes where the server says', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    await show();
    await until(() => !!input());
    await act(async () => type('12345'));
    expect(checks()).toHaveLength(0);
    await act(async () => type('123456'));
    await until(() => assign.mock.calls.length > 0);
    expect(checks().map((entry) => entry.body)).toEqual([{ challenge: CHALLENGE, code: '123456' }]);
    expect(assign).toHaveBeenCalledWith('/spaces/1');
});

it('sends a pasted “123 456” as its digits', async () => {
    vi.stubGlobal('location', { ...window.location, assign: vi.fn() });
    await show();
    await until(() => !!input());
    await act(async () => paste('123 456'));
    await until(() => checks().length > 0);
    expect(checks()[0]!.body).toEqual({ challenge: CHALLENGE, code: '123456' });
});

it.each([
    ['code_invalid', 'That code isn’t right.', true],
    ['code_expired', 'This code has expired or was tried too often.', false],
    ['method_off', 'That way of signing in is turned off here.', false],
    ['<b>made-up</b>', 'Sign-in failed. Try again, or sign in another way.', true],
])('words a %s refusal itself', async (code, words, boxes) => {
    verdict = { status: 400, body: { error: 'echo-me', code } };
    await show();
    await until(() => !!input());
    await act(async () => type('654321'));
    await until(() => !!host.querySelector('[role="alert"]'));
    expect(host.textContent).toContain(words);
    expect(host.textContent).not.toContain('echo-me');
    expect(host.textContent).not.toContain('made-up');
    expect(!!input()).toBe(boxes);
});

it('sends a new code, and goes back to the sign-in screen', async () => {
    await show();
    await until(() => !!button('Send a new code'));
    await act(async () => button('Send a new code')!.click());
    await until(() => !!host.textContent?.includes('A new code is on its way.'));
    expect(requests.find((entry) => entry.path === '/api/auth/web/social/code/resend')?.body).toEqual({
        challenge: CHALLENGE,
    });
    await act(async () => button('Sign in another way')!.click());
    await until(() => !!host.textContent?.includes('Continue with Google'));
    expect(input()).toBeNull();
});

it('ignores a challenge that isn’t one', async () => {
    await show('?social_code=short');
    await until(() => !!host.textContent?.includes('Continue with Google'));
    expect(requests.some((entry) => entry.path === '/api/auth/web/social/code')).toBe(false);
});
