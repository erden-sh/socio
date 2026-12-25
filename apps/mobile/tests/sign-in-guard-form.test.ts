import { createElement as h, forwardRef, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setCommitGuard, type SignInOutcome } from '../src/data/sign-in-flow';
import type { SignInInput } from '../src/platform/sign-in';

// The password field around a build's commit guard (socio-188). iOS offers to save a password when its
// field ends editing still holding it and then goes out of sight; the factory app's plugin check covers
// the form, and a refused sign-in has nothing to save. So with a guard set, the field is emptied and
// made no password field before the form goes busy (busy makes it read-only, which ends its editing),
// stays so after a refusal, and gets the password back when the guard lets the sign-in on. Without a
// guard (Socio's builds) nothing changes. Seen on the iOS simulator against a workspace without
// Factory: no "Save Password?" over the stop screen.

const signIn = vi.fn<(input: SignInInput) => Promise<SignInOutcome>>();

vi.mock('react-native', () => ({
    View: ({ children }: { children?: ReactNode }) => h('view', null, children),
    Alert: { alert: vi.fn() },
    Linking: { openURL: vi.fn(() => Promise.resolve()) },
    Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios },
}));
vi.mock('react-native-keyboard-controller', () => ({ useKeyboardState: () => false }));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({ navigate: vi.fn() }) }));
vi.mock('../src/i18n/use-t', () => ({ useSay: () => (words: unknown) => JSON.stringify(words) }));
vi.mock('../src/platform/sign-in', () => ({ signIn: (input: SignInInput) => signIn(input) }));
vi.mock('../src/platform/add-workspace', () => ({
    readWorkspaceManifest: () => Promise.reject(new Error('no manifest')),
}));
vi.mock('../src/platform/variant', () => ({ BUILD_VARIANT: 'production', IS_FACTORY_BUILD: false }));
vi.mock('../src/platform/sheet-sign-in', () => ({ HAS_SHEET: false, sheetSignIns: {} }));
vi.mock('../src/platform/social-sign-in', () => ({
    showsTestAccount: () => false,
    socialBuildWith: () => ({ google: false, apple: false }),
    socialSignIn: vi.fn(),
    TEST_ACCOUNTS: [],
    testAccountOf: () => null,
}));
vi.mock('../src/ui', () => ({
    Banner: ({ children }: { children?: ReactNode }) => h('banner', null, children),
    Button: (props: Record<string, unknown>) => h('button', props),
    Field: forwardRef((props: Record<string, unknown>, _ref) => h('field', props)),
    LOCAL_ART_MAX: 64,
    LocalAvatar: () => null,
    Screen: ({ children }: { children?: ReactNode }) => h('screen', null, children),
    Text: ({ children }: { children?: ReactNode }) => h('text', null, children),
}));
vi.mock('../src/screens/legal-links', () => ({ PrivacyLink: () => null }));
vi.mock('../src/screens/social-buttons', () => ({ SocialButtons: () => null }));
vi.mock('../src/screens/workspace-host', () => ({ WorkspaceHost: () => null }));

const { SignInScreen } = await import('../src/screens/sign-in');

const PASSWORD = 'pw-ada-7f3a-horse';
const PARAMS = {
    origin: 'https://acme.example.test',
    host: 'acme.example.test',
    name: 'Acme',
    logo: { kind: 'none' },
    methods: { emailPassword: true, emailReset: false, signUp: false },
    manifest: null,
};
const REFUSED: SignInOutcome = {
    kind: 'problem',
    problem: { kind: 'not-signed-in', status: null, code: null },
    wiped: [],
};

/** Animation frames, run by the test. */
const frames: (() => void)[] = [];

beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => frames.push(callback));
    frames.length = 0;
    signIn.mockReset();
});
afterEach(() => {
    vi.unstubAllGlobals();
    setCommitGuard(null);
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
/** Runs the one frame queued now, and what it lets go on. */
const oneFrame = async () => {
    const queued = frames.splice(0);
    expect(queued).toHaveLength(1);
    await act(async () => queued[0]());
};
/** Runs the frames queued so far, and what they let go on. */
const drawFrames = async () => {
    for (let round = 0; round < 4 && frames.length > 0; round++) {
        const queued = frames.splice(0);
        await act(async () => {
            for (const frame of queued) {
                frame();
            }
        });
    }
    await settle();
};

/** Fills the form in and submits it; the sign-in waits for `finish`, so a test looks in between. */
async function submitted() {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    let tree!: ReactTestRenderer;
    await act(() => {
        tree = create(h(SignInScreen, { route: { params: PARAMS } } as never));
    });
    await settle();
    const field = (testID: string) => tree.root.findByProps({ testID });
    await act(() => field('sign-in-email').props.onChangeText('ada@example.test'));
    await act(() => field('sign-in-password').props.onChangeText(PASSWORD));
    const seen: { input: SignInInput | null } = { input: null };
    let answer!: (outcome: SignInOutcome) => void;
    signIn.mockImplementation((given) => {
        seen.input = given;
        return new Promise((resolve) => {
            answer = resolve;
        });
    });
    await act(() => field('sign-in-submit').props.onPress());
    const password = () => field('sign-in-password').props as Record<string, unknown>;
    return {
        /** What the password field shows now, and whether it is a password field and editable. */
        shown: () => ({
            value: password().value,
            textContentType: password().textContentType,
            autoComplete: password().autoComplete,
            editable: password().editable,
        }),
        input: () => seen.input,
        type: (text: string) => act(() => (password().onChangeText as (text: string) => void)(text)),
        finish: async (outcome: SignInOutcome) => {
            await act(async () => answer(outcome));
            await settle();
        },
    };
}

const AS_TYPED = { value: PASSWORD, textContentType: 'password', autoComplete: 'current-password' };
const HIDDEN = { value: '', textContentType: 'none', autoComplete: 'off' };

describe('the password field in a build with a commit guard (socio-188)', () => {
    beforeEach(() => setCommitGuard(async () => null));

    it('is emptied and no password field while still editable, and only then goes busy and signs in', async () => {
        const form = await submitted();
        expect(form.shown()).toEqual({ ...HIDDEN, editable: true });
        expect(form.input()).toBeNull();
        // Two frames: after the first it is still editable and nothing is sent.
        await oneFrame();
        expect(form.shown()).toEqual({ ...HIDDEN, editable: true });
        expect(form.input()).toBeNull();
        await oneFrame();
        await settle();
        expect(form.shown()).toEqual({ ...HIDDEN, editable: false });
        expect(form.input()?.password).toBe(PASSWORD);
    });

    it('stays so when the guard turns the sign-in away, until the person types again', async () => {
        const form = await submitted();
        await drawFrames();
        await form.finish(REFUSED);
        expect(form.shown()).toEqual({ ...HIDDEN, editable: true });
        await form.type('p');
        expect(form.shown()).toEqual({
            value: 'p',
            textContentType: 'password',
            autoComplete: 'current-password',
            editable: true,
        });
    });

    it('gets the password back once the guard lets the sign-in on, drawn before the commit', async () => {
        const form = await submitted();
        await drawFrames();
        let resolved = false;
        await act(async () => {
            void input(form)
                .guardForm!.passed()
                .then(() => {
                    resolved = true;
                });
        });
        expect(form.shown()).toEqual({ ...AS_TYPED, editable: false });
        expect(resolved).toBe(false);
        await oneFrame();
        expect(resolved).toBe(false);
        await oneFrame();
        await settle();
        expect(resolved).toBe(true);
        await form.finish({ kind: 'committed', id: 'w-1', committed: 'new' });
    });
});

describe('Return on the password field', () => {
    const behavior = async () => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        let tree!: ReactTestRenderer;
        await act(() => {
            tree = create(h(SignInScreen, { route: { params: PARAMS } } as never));
        });
        await settle();
        return tree.root.findByProps({ testID: 'sign-in-password' }).props.submitBehavior as string;
    };

    it('keeps the field editing in a build with a guard, so it ends editing only once emptied', async () => {
        setCommitGuard(async () => null);
        expect(await behavior()).toBe('submit');
    });

    it("blurs and submits in Socio's builds, as before", async () => {
        expect(await behavior()).toBe('blurAndSubmit');
    });

    it('sends through the same path as the button, emptied first', async () => {
        setCommitGuard(async () => null);
        let tree!: ReactTestRenderer;
        await act(() => {
            tree = create(h(SignInScreen, { route: { params: PARAMS } } as never));
        });
        await settle();
        const field = (testID: string) => tree.root.findByProps({ testID });
        await act(() => field('sign-in-email').props.onChangeText('ada@example.test'));
        await act(() => field('sign-in-password').props.onChangeText(PASSWORD));
        signIn.mockImplementation(() => new Promise(() => undefined));
        await act(() => field('sign-in-password').props.onSubmitEditing());
        expect(field('sign-in-password').props.value).toBe('');
        expect(signIn).not.toHaveBeenCalled();
        await drawFrames();
        expect(signIn).toHaveBeenCalledWith(expect.objectContaining({ password: PASSWORD }));
    });
});

describe('the password field in a build without one (Socio)', () => {
    it('is left as typed, and the sign-in starts at once, even after a refusal', async () => {
        const form = await submitted();
        expect(form.shown()).toEqual({ ...AS_TYPED, editable: false });
        expect(form.input()?.password).toBe(PASSWORD);
        expect(frames).toHaveLength(0);
        await form.finish({
            kind: 'problem',
            problem: { kind: 'wrong-credentials', status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' },
            wiped: [],
        });
        expect(form.shown()).toEqual({ ...AS_TYPED, editable: true });
    });
});

const input = (form: Awaited<ReturnType<typeof submitted>>) => form.input()!;
