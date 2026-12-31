import { KeyRound } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import { DEACTIVATED_MESSAGE, type SignInMethods } from '@socio/shared/auth';
import { DEFAULT_BRANDING, type Branding } from '@socio/shared/branding';
import type { User } from '@socio/shared/types';
import {
    SOCIAL_PROVIDER_NAMES,
    WEB_SOCIAL_CODE_PARAM,
    webSocialChallengeSchema,
    webSocialCodeError,
    type WebSocialCodeError,
    type WebSocialCodeInfo,
} from '@socio/shared/web-social';
import type { SignInView } from '@socio/shared/web/web';

import { useErrorText } from '../i18n/error-text';
import { useInlinedOrOnDemand } from '../i18n/on-demand';
import { useRoleLabel } from '../i18n/roles';
import { api, ApiError } from '../lib/api';
import { useBrandingDocument } from '../lib/branding-meta';
import { Mascot } from '../locals/Mascot';
import { accounts, choice, primary, unlock, unlockError } from '../views/unlock';

import {
    authSession,
    completeSignInLink,
    requestPasswordReset,
    requestSignInLink,
    resendSocialCode,
    setPasswordFromLink,
    useSignInError,
    signInWithPasskey,
    signInWithPassword,
    signInWithProvider,
    signUp,
    socialCodeInfo,
    startWebSocial,
    verifySocialCode,
} from './auth-client';
import { pickSignInPanelItem, type SignInPanelItem } from './sign-in-panel-items';

import { SocialLogo } from '@/components/social-logos';
import {
    InputOTP,
    InputOTPGroup,
    InputOTPSeparator,
    InputOTPSlot,
    pasteDigits,
    REGEXP_ONLY_DIGITS,
} from '@/components/ui/input-otp';
import { Separator } from '@/components/ui/separator';
import { cn } from '@/lib/utils';

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
/**
 * What a form shows under it: our own words, or a failed request, which
 * `useErrorText` words at render, so its translation shows once its
 * namespace (`errors.auth` or `errors.common`, which the screen loads) is in.
 */
type Failure = { words: string } | { error: unknown };

/**
 * The sign-in screen: the mock user picker in development, or the methods
 * Better Auth is configured with (passkey, email and password, providers,
 * sign-in links). `/reset-password?token=…` (an invite or reset link) sets
 * a password; `/sign-in-link?token=…` (a one-time link) signs in.
 */
export function SignIn({
    session,
    onSignedIn,
    onPasswordSet = () => globalThis.history.replaceState(null, '', '/'),
}: {
    /**
     * What the server offers, from the shell loader, so the server renders
     * the same screen. Without it (a session that ended while open), it is
     * asked for.
     */
    session?: SignInView;
    onSignedIn: () => void;
    /** Leaves the link's address (the app navigates to `/`). */
    onPasswordSet?: () => void;
}) {
    const { t } = useTranslation(['shell.sign-in']);
    // Inlined, or loaded with its words (a failed load keeps the mascot, never keys).
    const ready = useInlinedOrOnDemand(['shell.sign-in']);
    const [brand, setBrand] = useState(session?.branding ?? DEFAULT_BRANDING);
    useBrandingDocument(brand);
    const [fetched, setFetched] = useState<SignInMethods | null>();
    // What failed: shown as its message, or ours.
    const [failure, setFailure] = useState<{ error: unknown }>();
    const error = failure && message(failure.error, t('shell.sign-in:errors.unreachable'));
    const given = !!session;
    useEffect(() => {
        if (given) {
            return;
        }
        authSession()
            .then((found) => {
                setFetched(found.methods ?? null);
                setBrand(found.branding ?? DEFAULT_BRANDING);
            })
            .catch((e) => setFailure({ error: e }));
    }, [given]);
    const methods = session ? (session.methods ?? null) : fetched;
    // The router's location: the same on the server and in the browser.
    const location = useLocation();
    const query = new URLSearchParams(location.search);
    const [token, setToken] = useState(() => (location.pathname === '/reset-password' ? query.get('token') : null));
    const [notice, setNotice] = useState('');
    const linkToken = location.pathname === '/sign-in-link' ? query.get('token') : null;
    const parsedChallenge = webSocialChallengeSchema.safeParse(query.get(WEB_SOCIAL_CODE_PARAM));
    const [challenge, setChallenge] = useState(parsedChallenge.success ? parsedChallenge.data : null);
    // Signed out in this tab, its words come before the loader's (or on
    // demand, for a session that ended): the screen waits for them.
    if (!ready) {
        return (
            <main className={unlock}>
                <Mascot state="working" />
            </main>
        );
    }
    if (linkToken) {
        return <SignInWithLink token={linkToken} />;
    }
    if (token) {
        return (
            <SetPassword
                token={token}
                onDone={() => {
                    onPasswordSet();
                    setToken(null);
                    setNotice(t('shell.sign-in:password-set'));
                }}
            />
        );
    }
    if (challenge) {
        return (
            <SocialCodeSignIn
                brand={session?.branding ?? brand}
                challenge={challenge}
                onAnotherWay={() => setChallenge(null)}
            />
        );
    }
    if (methods === null) {
        return <MockSignIn onSignedIn={onSignedIn} />;
    }
    if (!methods) {
        return (
            <main className={unlock}>
                <Mascot state="working" />
                {error && (
                    <p className={unlockError} role="alert">
                        {error}
                    </p>
                )}
            </main>
        );
    }
    return (
        <AccountSignIn brand={session?.branding ?? brand} methods={methods} onSignedIn={onSignedIn} notice={notice} />
    );
}

/** Development sign-in: pick one of the server's mock users. */
function MockSignIn({ onSignedIn }: { onSignedIn: () => void }) {
    const { t } = useTranslation(['shell.sign-in']);
    const roleLabel = useRoleLabel();
    const [users, setUsers] = useState<User[]>();
    const [error, setError] = useState('');
    const [unloaded, setUnloaded] = useState<{ error: unknown }>();
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        api<User[]>('/auth/mock/users')
            .then(setUsers)
            .catch((e) => setUnloaded({ error: e }));
    }, []);
    const shown = error || (unloaded ? message(unloaded.error, t('shell.sign-in:errors.users')) : '');
    return (
        <main className={unlock}>
            <Mascot />
            <h1>{t('shell.sign-in:mock.title')}</h1>
            <p>{t('shell.sign-in:mock.choose')}</p>
            <div className={accounts}>
                {users?.map((user) => (
                    <button
                        key={user.id}
                        className={primary}
                        disabled={busy}
                        onClick={async () => {
                            setBusy(true);
                            setError('');
                            setUnloaded(undefined);
                            try {
                                await api('/auth/mock/login', 'POST', { userId: user.id });
                                onSignedIn();
                            } catch (e) {
                                setError(message(e, t('shell.sign-in:errors.sign-in')));
                            } finally {
                                setBusy(false);
                            }
                        }}
                    >
                        {t('shell.sign-in:mock.continue', { name: user.name })}
                        <small>{roleLabel(user.role)}</small>
                    </button>
                ))}
            </div>
            {shown && (
                <p className={unlockError} role="alert">
                    {shown}
                </p>
            )}
            <p>{t('shell.sign-in:mock.warning')}</p>
        </main>
    );
}

/** Real sign-in: whichever of passkey, password and providers are on. */
function AccountSignIn({
    brand,
    methods,
    onSignedIn,
    notice: initialNotice = '',
}: {
    brand: Branding;
    methods: SignInMethods;
    onSignedIn: () => void;
    notice?: string;
}) {
    const { t } = useTranslation(['shell.sign-in']);
    const signInError = useSignInError();
    const errorText = useErrorText(['auth', 'common']);
    const location = useLocation();
    const navigate = useNavigate();
    const query = new URLSearchParams(location.search);
    // What failed: the words for an `?error=` on arrival, or a failed
    // request, worded at render so its translation shows once it's in.
    const [failure, setFailure] = useState<Failure | undefined>(() => {
        const code = query.get('error');
        // Deactivated (Better Auth's BANNED_USER, from a link): worded as
        // the same refusal from a request is.
        if (code === 'BANNED_USER') {
            return { error: new ApiError(DEACTIVATED_MESSAGE, 403, code) };
        }
        const words = signInError(code, query.get('error_description'));
        return words ? { words } : undefined;
    });
    const error =
        failure && ('words' in failure ? failure.words : errorText(failure.error, t('shell.sign-in:errors.sign-in')));
    const [notice, setNotice] = useState(initialNotice);
    const [busy, setBusy] = useState(false);
    const [mode, setMode] = useState<'sign-in' | 'sign-up' | 'forgot' | 'link'>('sign-in');
    // The Socio app's sign-in sheet (`app=1`, CB-352): no sign-up there, and
    // no website Google or Apple sign-in either (the app has its own).
    const sheet = location.pathname === '/device/continue' && query.get('app') === '1';
    const offerSignUp = methods.signUp && !sheet;
    const social = sheet ? [] : (methods.social ?? []);
    const [name, setName] = useState('');
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    // Drop ?error=… so a reload doesn't show it again (once, on arrival).
    const hasError = query.has('error');
    useEffect(() => {
        if (hasError) {
            // Only the error goes: the page keeps the rest of its address.
            const rest = new URLSearchParams(location.search);
            rest.delete('error');
            rest.delete('error_description');
            void navigate(`${location.pathname}${rest.size ? `?${rest}` : ''}${location.hash}`, { replace: true });
        }
        // Once, on arrival: later navigations carry no ?error to drop.
        // oxlint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const form = methods.password || mode === 'link';
    // Buttons over the form get an "or" between them and it.
    const buttonsAbove =
        (mode === 'sign-in' && (methods.passkey || social.length > 0 || (methods.signInLink && !methods.password))) ||
        methods.providers.length > 0;
    const run = async (action: () => Promise<unknown>, after = onSignedIn) => {
        setBusy(true);
        setFailure(undefined);
        setNotice('');
        try {
            await action();
            after();
        } catch (e) {
            setFailure({ error: e });
        } finally {
            setBusy(false);
        }
    };
    const submit = (e: FormEvent) => {
        e.preventDefault();
        if (mode === 'link') {
            void run(
                () => requestSignInLink(email),
                () => setNotice(t('shell.sign-in:link-sent')),
            );
        } else if (mode === 'forgot') {
            void run(
                () => requestPasswordReset(email),
                () => setNotice(t('shell.sign-in:reset-sent')),
            );
        } else if (mode === 'sign-up') {
            void run(() => signUp(name, email, password));
        } else {
            void run(() => signInWithPassword(email, password));
        }
    };
    return (
        <SignInSplit brand={brand}>
            <main className={cn(unlock, 'w-full')}>
                {brand.logo === DEFAULT_BRANDING.logo ? (
                    <Mascot />
                ) : (
                    <img src={brand.logo} alt="" className="size-32 object-contain" />
                )}
                <h1>{t('shell.sign-in:welcome')}</h1>
                <p>{t('shell.sign-in:sign-in-to', { name: brand.name })}</p>
                <div className="my-4.5 flex flex-col gap-2.5">
                    {methods.passkey && mode === 'sign-in' && (
                        <button className={choice} disabled={busy} onClick={() => void run(signInWithPasskey)}>
                            <KeyRound aria-hidden="true" />
                            {t('shell.sign-in:passkey')}
                        </button>
                    )}
                    {mode === 'sign-in' &&
                        social.map((provider) => (
                            // A plain button (a data-slot would drop style.css's base rule).
                            <button
                                key={`social-${provider}`}
                                data-social={provider}
                                className={choice}
                                disabled={busy}
                                onClick={() =>
                                    void run(
                                        () => startWebSocial(provider, 'signin'),
                                        () => {},
                                    )
                                }
                            >
                                <SocialLogo provider={provider} />
                                {t('shell.sign-in:social', { name: SOCIAL_PROVIDER_NAMES[provider] })}
                            </button>
                        ))}
                    {methods.providers.map((provider) => (
                        <button
                            key={provider.id}
                            className={choice}
                            disabled={busy}
                            onClick={() => void run(() => signInWithProvider(provider.id))}
                        >
                            {t('shell.sign-in:provider', { name: provider.name })}
                        </button>
                    ))}
                    {methods.signInLink && !methods.password && mode === 'sign-in' && (
                        <button className={choice} disabled={busy} onClick={() => setMode('link')}>
                            {t('shell.sign-in:send-link')}
                        </button>
                    )}
                </div>
                {buttonsAbove && form && (
                    <div
                        data-or
                        className="-mt-1 mb-3.5 flex items-center gap-3 text-[12px] text-[#999dab] dark:text-[#9da1af]"
                    >
                        <Separator className="flex-1" />
                        {t('shell.sign-in:or')}
                        <Separator className="flex-1" />
                    </div>
                )}
                {form && (
                    <form onSubmit={submit} aria-label={t('shell.sign-in:form')}>
                        {mode === 'sign-up' && (
                            <input
                                aria-label={t('shell.sign-in:name')}
                                placeholder={t('shell.sign-in:name-placeholder')}
                                autoComplete="name"
                                value={name}
                                maxLength={80}
                                required
                                onChange={(e) => setName(e.target.value)}
                            />
                        )}
                        <input
                            type="email"
                            aria-label={t('shell.sign-in:email')}
                            placeholder={t('shell.sign-in:email')}
                            autoComplete="username"
                            value={email}
                            required
                            onChange={(e) => setEmail(e.target.value)}
                        />
                        {mode !== 'forgot' && mode !== 'link' && (
                            <input
                                type="password"
                                aria-label={t('shell.sign-in:password')}
                                placeholder={t('shell.sign-in:password')}
                                autoComplete={mode === 'sign-up' ? 'new-password' : 'current-password'}
                                value={password}
                                minLength={mode === 'sign-up' ? 10 : undefined}
                                required
                                onChange={(e) => setPassword(e.target.value)}
                            />
                        )}
                        <button className={cn(choice, primary)} disabled={busy}>
                            {mode === 'forgot'
                                ? t('shell.sign-in:send-reset')
                                : mode === 'link'
                                  ? t('shell.sign-in:send-link')
                                  : mode === 'sign-up'
                                    ? t('shell.sign-in:create-account')
                                    : t('shell.sign-in:sign-in')}
                        </button>
                        {mode === 'sign-in' && methods.emailReset && (
                            <button type="button" className={choice} onClick={() => setMode('forgot')}>
                                {t('shell.sign-in:forgot')}
                            </button>
                        )}
                        {mode === 'sign-in' && methods.signInLink && (
                            <button type="button" className={choice} onClick={() => setMode('link')}>
                                {t('shell.sign-in:send-link')}
                            </button>
                        )}
                        {mode === 'sign-in' && offerSignUp && (
                            <button type="button" className={choice} onClick={() => setMode('sign-up')}>
                                {t('shell.sign-in:sign-up')}
                            </button>
                        )}
                        {mode !== 'sign-in' && (
                            <button type="button" className={choice} onClick={() => setMode('sign-in')}>
                                {t('shell.sign-in:back')}
                            </button>
                        )}
                    </form>
                )}
                {notice && <p role="status">{notice}</p>}
                {error && (
                    <p className={unlockError} role="alert">
                        {error}
                    </p>
                )}
            </main>
        </SignInSplit>
    );
}

/**
 * Wide screens (lg, 1024 px and up): the brand panel on the left, the
 * screen's `<main>` on the right as it is on narrow ones, where the panel
 * is hidden. The `<main>` takes `w-full`: in the column, auto margins alone
 * would shrink it to its content.
 */
function SignInSplit({ brand, children }: { brand: Branding; children: ReactNode }) {
    return (
        <div className="lg:grid lg:min-h-screen lg:grid-cols-2">
            <SignInPanel brand={brand} />
            <div className="lg:flex lg:flex-col lg:justify-center">{children}</div>
        </div>
    );
}

/**
 * The brand panel beside the sign-in form on wide screens (lg, 1024 px and
 * up): the workspace's logo and name, and one item (a fact, a quote or a
 * testimonial) picked at random. Picked after hydration, so the server's
 * page and the browser's agree; the panel is decoration, hidden from
 * narrow screens.
 */
function SignInPanel({ brand }: { brand: Branding }) {
    const { t } = useTranslation(['shell.sign-in']);
    const [item, setItem] = useState<SignInPanelItem>();
    useEffect(() => setItem(pickSignInPanelItem()), []);
    return (
        <aside
            aria-label={t('shell.sign-in:panel.label')}
            data-slot="sign-in-panel"
            className="hidden flex-col justify-between gap-10 bg-[linear-gradient(160deg,#438c81,#1f4a44)] p-12 text-white lg:flex dark:bg-[linear-gradient(160deg,#2f615a,#133d37)]"
        >
            <div className="flex items-center gap-3 text-xl font-semibold">
                <img src={brand.logo} alt="" className="size-11 rounded-[10px] object-contain" />
                {brand.name}
            </div>
            {item ? (
                <figure className="m-0 max-w-[30rem]">
                    {item.kind === 'fact' && (
                        <p className="mb-3 text-[13px] font-medium tracking-wide uppercase opacity-80">
                            {t('shell.sign-in:panel.fact')}
                        </p>
                    )}
                    <blockquote className="m-0 text-[26px] leading-snug font-medium text-balance">
                        {t(`shell.sign-in:panel.items.${item.text}`)}
                    </blockquote>
                    {item.attribution && (
                        <figcaption className="mt-4 text-[15px] opacity-85">
                            {t('shell.sign-in:panel.attribution', { name: item.attribution })}
                        </figcaption>
                    )}
                </figure>
            ) : (
                <div />
            )}
            <div />
        </aside>
    );
}

const CODE_ERROR_KEYS = {
    code_invalid: 'invalid',
    code_expired: 'expired',
    too_many: 'too-many',
    method_off: 'method-off',
    not_linked: 'not-linked',
    deactivated: 'deactivated',
    provider_unavailable: 'unavailable',
    failed: 'failed',
} as const satisfies Record<WebSocialCodeError, string>;

/**
 * `?social_code=…`: back from a Google or Apple sign-in whose address the
 * provider isn't the authority for, so a code went to the account's
 * address. The six boxes send it on the last digit or a paste (no submit
 * button); this browser's code cookie binds it. Words for refusals come
 * from the closed list, never the server's text.
 */
function SocialCodeSignIn({
    brand,
    challenge,
    onAnotherWay,
}: {
    brand: Branding;
    challenge: string;
    onAnotherWay: () => void;
}) {
    const { t } = useTranslation(['shell.sign-in']);
    const location = useLocation();
    const navigate = useNavigate();
    const [info, setInfo] = useState<WebSocialCodeInfo>();
    const [digits, setDigits] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<WebSocialCodeError>();
    const [notice, setNotice] = useState('');
    const field = useRef<HTMLInputElement>(null);
    const words = (failure: unknown) => webSocialCodeError(failure instanceof ApiError ? failure.code : undefined);
    useEffect(() => {
        socialCodeInfo(challenge)
            .then(setInfo)
            .catch((failure) => setError(words(failure)));
        // The challenge stays out of the address bar's history once read.
        const rest = new URLSearchParams(location.search);
        rest.delete(WEB_SOCIAL_CODE_PARAM);
        void navigate(`${location.pathname}${rest.size ? `?${rest}` : ''}`, { replace: true });
        // Once, for this challenge.
        // oxlint-disable-next-line react-hooks/exhaustive-deps
    }, [challenge]);
    const dead =
        error === 'code_expired' || error === 'not_linked' || error === 'method_off' || error === 'deactivated';
    const confirm = async (code: string) => {
        if (busy) {
            return;
        }
        setBusy(true);
        setError(undefined);
        setNotice('');
        try {
            const { next } = await verifySocialCode(challenge, code);
            globalThis.location.assign(next);
        } catch (failure) {
            setError(words(failure));
            setDigits('');
            field.current?.focus();
        } finally {
            setBusy(false);
        }
    };
    const resend = async () => {
        setBusy(true);
        setError(undefined);
        setNotice('');
        try {
            setInfo(await resendSocialCode(challenge));
            setNotice(t('shell.sign-in:social-code.resent'));
        } catch (failure) {
            setError(words(failure));
        } finally {
            setBusy(false);
        }
    };
    return (
        <SignInSplit brand={brand}>
            <main className={cn(unlock, 'w-full')}>
                <Mascot />
                <h1>{t('shell.sign-in:social-code.title')}</h1>
                {info && (
                    <p>
                        {t('shell.sign-in:social-code.sent', {
                            email: info.email,
                            name: SOCIAL_PROVIDER_NAMES[info.provider],
                        })}
                    </p>
                )}
                {!dead && (
                    <div className="flex flex-col items-center gap-2">
                        <InputOTP
                            ref={field}
                            aria-label={t('shell.sign-in:social-code.label')}
                            aria-describedby="social-code-hint"
                            name="social-code"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            maxLength={6}
                            pattern={REGEXP_ONLY_DIGITS}
                            // A pasted "123 456" or "123-456" keeps its digits.
                            pasteTransformer={pasteDigits}
                            containerClassName="justify-center"
                            autoFocus
                            disabled={busy}
                            value={digits}
                            onChange={(next) => {
                                setDigits(next);
                                // The 6th digit, typed or pasted, sends it: there is no submit button.
                                if (next.length === 6 && next !== digits) {
                                    void confirm(next);
                                }
                            }}
                        >
                            <InputOTPGroup>
                                <InputOTPSlot index={0} />
                                <InputOTPSlot index={1} />
                                <InputOTPSlot index={2} />
                            </InputOTPGroup>
                            <InputOTPSeparator />
                            <InputOTPGroup>
                                <InputOTPSlot index={3} />
                                <InputOTPSlot index={4} />
                                <InputOTPSlot index={5} />
                            </InputOTPGroup>
                        </InputOTP>
                        <p id="social-code-hint" className="text-sm text-muted-foreground">
                            {t('shell.sign-in:social-code.hint')}
                        </p>
                    </div>
                )}
                {/* Not `accounts`: its justify-between would push the words to the start. */}
                <div className="my-4.5 flex flex-col gap-2.5">
                    {!dead && (
                        <button className={choice} disabled={busy} onClick={() => void resend()}>
                            {t('shell.sign-in:social-code.resend')}
                        </button>
                    )}
                    <button className={choice} disabled={busy} onClick={onAnotherWay}>
                        {t('shell.sign-in:social-code.another-way')}
                    </button>
                </div>
                {notice && <p role="status">{notice}</p>}
                {error && (
                    <p className={unlockError} role="alert">
                        {t(`shell.sign-in:social-code.errors.${CODE_ERROR_KEYS[error]}`)}
                    </p>
                )}
            </main>
        </SignInSplit>
    );
}

/**
 * `/sign-in-link?token=…`, a one-time link from Telegram: one click signs
 * in. Opening the page alone doesn't, so a link preview or a scanner that
 * fetches it doesn't use the link up.
 */
function SignInWithLink({ token }: { token: string }) {
    const { t } = useTranslation(['shell.sign-in']);
    return (
        <main className={unlock}>
            <Mascot />
            <h1>{t('shell.sign-in:link.title')}</h1>
            <p>{t('shell.sign-in:link.once')}</p>
            <div className="my-4.5 flex flex-col">
                <button className={cn(choice, primary)} onClick={() => completeSignInLink(token)}>
                    {t('shell.sign-in:link.continue')}
                </button>
            </div>
            <p>{t('shell.sign-in:link.unasked')}</p>
        </main>
    );
}

/** `/reset-password?token=…`: choose a password, then sign in with it. */
function SetPassword({ token, onDone }: { token: string; onDone: () => void }) {
    const { t } = useTranslation(['shell.sign-in']);
    const errorText = useErrorText(['auth', 'common']);
    const [password, setPassword] = useState('');
    const [repeat, setRepeat] = useState('');
    // Our words when the two differ, else the failed request, worded at render.
    const [failure, setFailure] = useState<Failure>();
    const error =
        failure &&
        ('words' in failure ? failure.words : errorText(failure.error, t('shell.sign-in:set-password.failed')));
    const [busy, setBusy] = useState(false);
    return (
        <main className={unlock}>
            <Mascot />
            <h1>{t('shell.sign-in:set-password.title')}</h1>
            <p>{t('shell.sign-in:set-password.rules')}</p>
            <form
                onSubmit={async (e) => {
                    e.preventDefault();
                    if (password !== repeat) {
                        return setFailure({ words: t('shell.sign-in:set-password.differ') });
                    }
                    setBusy(true);
                    setFailure(undefined);
                    try {
                        await setPasswordFromLink(token, password);
                        onDone();
                    } catch (e) {
                        setFailure({ error: e });
                    } finally {
                        setBusy(false);
                    }
                }}
            >
                <input
                    type="password"
                    aria-label={t('shell.sign-in:set-password.new')}
                    autoComplete="new-password"
                    minLength={10}
                    maxLength={128}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                />
                <input
                    type="password"
                    aria-label={t('shell.sign-in:set-password.repeat')}
                    autoComplete="new-password"
                    required
                    value={repeat}
                    onChange={(e) => setRepeat(e.target.value)}
                />
                <button className={cn(choice, primary)} disabled={busy}>
                    {t('shell.sign-in:set-password.submit')}
                </button>
            </form>
            {error && (
                <p className={unlockError} role="alert">
                    {error}
                </p>
            )}
        </main>
    );
}
