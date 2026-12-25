import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import {
    PASTE_LENGTH,
    pastedCode,
    SIGNIN_EXPIRED,
    signinExpired,
    signinTimeLeft,
    signinTitle,
    signinWords,
} from '../../src/factory/signin-view';
import { type BrokerConnection, readWaiting, type WaitingSignin } from '../../src/net/factory/waiting';

// An account's Claude sign-in (factory-316): read from the broker's list, said on a card, its page opened
// only by a tap, and the pasted code sent back.

const NOW = Date.UTC(2026, 11, 24, 9, 41);
const RAW = {
    type: 'signin',
    id: 'signin:Work',
    account: 'Work',
    goal: 'Sign in to Claude for this account',
    text: 'Open the sign-in page, sign in, and paste the code it shows here.',
    url: 'https://claude.ai/oauth/authorize?code=true&state=s',
    at: NOW - 60_000,
    expires_in: 600,
};
const read = (raw: Record<string, unknown>) => readWaiting({ items: [raw], now: NOW }).signins[0]!;

describe("the broker's sign-in item", () => {
    it('reads its page and when it runs out, by the broker’s clock', () => {
        const item = read(RAW);
        expect(item).toMatchObject({ account: 'Work', url: RAW.url, expiresAt: NOW + 600_000 });
        expect(read({ ...RAW, expires_in: undefined }).expiresAt).toBe(null);
        expect(read({ ...RAW, expires_in: -5 }).expiresAt).toBe(NOW);
    });

    it('opens only an https page, as the broker’s own page allows', () => {
        for (const url of ['javascript:alert(1)', 'http://claude.ai/x', 'not a url', 42]) {
            expect(read({ ...RAW, url }).url, String(url)).toBe(null);
        }
    });

    it('counts one with no account as unreadable, never a card for nobody', () => {
        const list = readWaiting({ items: [{ ...RAW, account: undefined }], now: NOW });
        expect([list.signins.length, list.unreadable]).toEqual([0, 1]);
    });
});

describe('the sign-in card’s words', () => {
    const item = read(RAW);

    it('says whose sign-in it is and how long the page stays good', () => {
        expect(signinTitle(item)).toBe('Work needs a Claude sign-in');
        expect(signinTimeLeft(item, NOW)).toBe('10 min left');
        expect(signinTimeLeft(item, NOW + 9.5 * 60_000)).toBe('Less than a minute left');
        expect(signinTimeLeft(item, NOW + 600_000)).toBe('Ran out');
        expect(signinTimeLeft({ expiresAt: null }, NOW)).toBe(null);
        expect([
            signinExpired(item, NOW),
            signinExpired(item, NOW + 600_000),
            signinExpired({ expiresAt: null }, NOW),
        ]).toEqual([false, true, false]);
        expect(signinWords(item, NOW)).toBe(
            'Work needs a Claude sign-in. Sign in to Claude for this account. Open the sign-in page, sign in, and paste the code it shows here. 10 min left.',
        );
    });

    it('sends a code once it is pasted whole, never a letter at a time', () => {
        expect(pastedCode('', 'abc')).toBe(null);
        expect(pastedCode('', `  ${'x'.repeat(PASTE_LENGTH)}#state  `)).toBe(`${'x'.repeat(PASTE_LENGTH)}#state`);
        expect(pastedCode('abc', 'abcd')).toBe(null);
        expect(pastedCode('', ' '.repeat(PASTE_LENGTH))).toBe(null);
    });
});

const openURL = vi.fn((_url: string) => Promise.resolve(true));
vi.mock('react-native', () => ({
    View: ({ children }: { children?: ReactNode }) => h('view', null, children),
    Linking: { openURL: (url: string) => openURL(url) },
}));
vi.mock('../../src/ui', () => ({
    Banner: ({ children }: { children: ReactNode }) => h('banner', null, children),
    Text: ({ children }: { children: ReactNode }) => h('text', null, children),
}));
vi.mock('../../src/factory/phone-ui', () => ({
    FactoryCard: ({ children, testID }: { children: ReactNode; testID?: string }) => h('card', { testID }, children),
    FactoryButton: (props: Record<string, unknown>) => h('button', props),
    FactoryField: (props: Record<string, unknown>) => h('field', props),
}));
const { SigninCard } = await import('../../src/factory/signin-card');

describe('the sign-in card', () => {
    const posts: { url: string; body: unknown }[] = [];
    const reply: { status: number; body: unknown } = { status: 200, body: { account: 'Work', signed_in: true } };
    const connection: BrokerConnection = {
        origin: 'https://factory.example',
        headers: () => ({}),
        fetch: (url, init) => {
            posts.push({ url, body: JSON.parse(String(init?.body)) });
            return Promise.resolve(Response.json(reply.body, { status: reply.status }));
        },
    };
    const mount = async (item: WaitingSignin, now = NOW) => {
        const done = vi.fn(() => Promise.resolve());
        let tree!: ReactTestRenderer;
        await act(() => {
            tree = create(h(SigninCard, { item, now, connection, done }));
        });
        const byId = (id: string) => tree.root.findByProps({ testID: id });
        const words = () =>
            tree.root
                .findAllByType('text' as never)
                .flatMap((node) => [node.props.children].flat())
                .filter((part): part is string => typeof part === 'string');
        return { tree, byId, words, done };
    };

    it('opens the sign-in page in the system browser only when it is tapped', async () => {
        openURL.mockClear();
        const view = await mount(read(RAW));
        expect(view.words()).toEqual(expect.arrayContaining(['Work needs a Claude sign-in', '10 min left']));
        expect(openURL).not.toHaveBeenCalled();
        await act(() => (view.byId('inbox-signin-Work-open').props.onPress as () => void)());
        expect(openURL.mock.calls).toEqual([[RAW.url]]);
    });

    it('sends the pasted code for its account, then reads the list again', async () => {
        posts.length = 0;
        const view = await mount(read(RAW));
        const field = () => view.byId('inbox-signin-Work-code');
        await act(() => (field().props.onChangeText as (text: string) => void)('a'));
        expect(posts).toEqual([]);
        await act(async () => {
            (field().props.onChangeText as (text: string) => void)('a code#from-the-page');
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(posts).toEqual([
            { url: 'https://factory.example/api/signin-code', body: { account: 'Work', code: 'a code#from-the-page' } },
        ]);
        expect(view.done).toHaveBeenCalledTimes(1);
    });

    it("says the broker's refusal and keeps the card", async () => {
        reply.status = 400;
        reply.body = { error: "Claude Code says: That doesn't look like the full code." };
        const view = await mount(read(RAW));
        await act(async () => {
            (view.byId('inbox-signin-Work-code').props.onChangeText as (text: string) => void)('half-of-a-code');
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(view.tree.root.findAllByType('banner' as never)).toHaveLength(1);
        expect(view.done).not.toHaveBeenCalled();
        reply.status = 200;
    });

    it('offers nothing to open once it has run out, or when its page is not https', async () => {
        const ran = await mount(read(RAW), NOW + 600_000);
        expect(ran.words()).toContain(SIGNIN_EXPIRED);
        expect(ran.tree.root.findAllByProps({ testID: 'inbox-signin-Work-open' })).toHaveLength(0);
        const unsafe = await mount(read({ ...RAW, url: 'javascript:alert(1)' }));
        expect(unsafe.tree.root.findAllByProps({ testID: 'inbox-signin-Work-open' })).toHaveLength(0);
    });
});
