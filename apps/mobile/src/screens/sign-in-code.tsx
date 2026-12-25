import type { StaticScreenProps } from '@react-navigation/native';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { formatCode } from '@socio/shared/device-sign-in';

import type { PendingCodeView } from '../data/code-flow';
import type { StagedLogo } from '../data/logo';
import type { SignInOutcome } from '../data/sign-in-flow';
import { useSay } from '../i18n/use-t';
import { gettingIn, type Words } from '../i18n/words';
import {
    CODE_FIELD_HINT,
    CODE_REQUEST_GONE,
    type CodeChannel,
    codeEmailHint,
    codeRefusal,
    codeRequestLine,
    codeSentLine,
    codeStepTitle,
    codeToSubmit,
    codeWrongLine,
    readCodeField,
    sendAgainLabel,
    sendAgainSeconds,
    SIGN_IN_CODE_GROUPS,
} from '../net/sign-in-codes';
import { codeFlow, listenForFilledCode, takeFilledCode } from '../platform/code-sign-in';
import { cleanCode } from '../shell/code-boxes';
import { Banner, Button, CodeBoxes, Field, Screen, Text } from '../ui';

import type { ConfirmWorkspaceParams } from './confirm-workspace';
import { COMMIT_FAILED, settle, type Shown } from './sign-in';
import { WorkspaceHost } from './workspace-host';

// A sign-in code by email or Telegram, from SignIn's "Email me a code" or "Send a code
// to my Telegram" (with the workspace in its params), or opened by the code's link after a kill (no
// params: the pending request names the workspace). Two steps:
// - the email, then Send code: a fresh request (src/data/code-flow.ts). Nothing on the screen says
//   whether the email has an account: the server answers the same either way.
// - "Enter the code we sent to your email" (or "…to your Telegram"): the code in 8 boxes, 4 – 4
//   (`CodeBoxes`, CB-575: one hidden field behind them, which keeps the system's one-time-code
//   autofill), taking it with or without its dash, pasted or typed, any case (`readCodeField`); the
//   code's link fills it in.
//   There is no Sign in button (the owner, 2026-11-26): the field submits itself on its last symbol,
//   a paste or the link's code (`codeToSubmit`), and redeems and commits as the password form does
//   (`settle`: the same another-person question), with the codes' own words for each refusal
//   (`codeRefusal`). A wrong code clears the field and says the tries left under it
//   (`codeWrongLine`), where the keyboard, which stays up, doesn't cover it. A dead
//   request (expired, its 5 tries used, another build's, its channel changed, the method off) goes
//   back to the email with its line.
//   Send again waits a minute after each send; "Use another email" starts over.
// The code is in the field and the redeem's body only: never in params, a log or a problem.

export type SignInCodeParams =
    | (ConfirmWorkspaceParams & {
          /** The manifest's channel for codes. */
          readonly channel: CodeChannel;
      })
    | undefined;

const MASCOT: StagedLogo = { kind: 'mascot' };

/** The server said the code isn't right (`code_invalid`): the request still has tries. */
const isWrongCode = (outcome: SignInOutcome) => outcome.kind === 'problem' && outcome.problem.kind === 'code-invalid';

type Phase = 'loading' | 'email' | 'code' | 'gone';

const hostOf = (origin: string) => {
    try {
        return new URL(origin).host;
    } catch {
        return origin;
    }
};

export function SignInCodeScreen({ route }: StaticScreenProps<SignInCodeParams>) {
    const params = route.params;
    const say = useSay();
    const [phase, setPhase] = useState<Phase>('loading');
    const [pending, setPending] = useState<PendingCodeView | null>(null);
    /** The workspace a link's pending request named (no params), kept when the request goes. */
    const [held, setHeld] = useState<{ origin: string; name: string; channel: CodeChannel } | null>(null);
    const [email, setEmail] = useState('');
    const [codeText, setCodeText] = useState('');
    /** A whole code to redeem as soon as the screen can (typed, pasted or filled in by its link). */
    const [queued, setQueued] = useState<string | null>(null);
    /** The wrong codes this screen saw for the pending request: the tries left are counted from it. */
    const [wrong, setWrong] = useState(0);
    /**
     * The last wrong code's line, under the boxes (the field's error, as the web's): the keyboard stays
     * up for the next try and would cover the screen's banner. It goes with the next key.
     */
    const [wrongLine, setWrongLine] = useState<Words | null>(null);
    const [busy, setBusy] = useState(false);
    const [shown, setShown] = useState<Shown | null>(null);
    const [now, setNow] = useState(() => Date.now());
    const mounted = useRef(true);
    // Going back ends a redeem in flight (and the build's check of the workspace after it): nothing commits.
    const redeeming = useRef<AbortController | null>(null);

    const origin = params?.origin ?? held?.origin ?? null;
    const name = params?.name ?? held?.name ?? '';
    const channel: CodeChannel = pending?.channel ?? params?.channel ?? held?.channel ?? 'email';
    const logo = params?.logo ?? MASCOT;

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            redeeming.current?.abort();
        };
    }, []);

    // The pending request, if it is this workspace's (or, opened by a link, whichever it is), and a
    // code its link filled in.
    useEffect(() => {
        const given = params?.origin ?? null;
        codeFlow()
            .pending()
            .then(
                (found) => {
                    if (!mounted.current) {
                        return;
                    }
                    const mine = found !== null && (given === null || found.origin === given) ? found : null;
                    const filled = takeFilledCode();
                    if (mine !== null) {
                        setPending(mine);
                        setHeld({ origin: mine.origin, name: mine.name, channel: mine.channel });
                        setEmail(mine.email);
                        setPhase('code');
                        if (filled !== null) {
                            setCodeText(cleanCode(filled, 'letters'));
                            setQueued(formatCode(filled));
                        }
                    } else {
                        setPhase(given === null ? 'gone' : 'email');
                    }
                },
                (error: unknown) => {
                    console.warn('[code] pending not read', error instanceof Error ? error.name : 'unknown');
                    if (mounted.current) {
                        setPhase(given === null ? 'gone' : 'email');
                    }
                },
            );
    }, [params?.origin]);

    // A code link while this screen shows fills the field in.
    useEffect(
        () =>
            listenForFilledCode(() => {
                const filled = takeFilledCode();
                if (filled !== null) {
                    setCodeText(cleanCode(filled, 'letters'));
                    setShown(null);
                    setWrongLine(null);
                    setQueued(formatCode(filled));
                }
            }),
        [],
    );

    const waitSeconds = pending === null ? 0 : sendAgainSeconds(pending.sentAt, now);
    // The Send again countdown.
    useEffect(() => {
        if (phase !== 'code' || waitSeconds === 0) {
            return;
        }
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [phase, waitSeconds]);

    const send = async (to: string) => {
        if (busy || origin === null || to.trim() === '') {
            return;
        }
        setBusy(true);
        setShown(null);
        let next: Shown | null = null;
        try {
            const sent = await codeFlow().send({ origin, name, email: to, channel });
            if (sent.kind === 'sent') {
                if (mounted.current) {
                    setPending(sent.pending);
                    setNow(Date.now());
                    setCodeText('');
                    setWrong(0);
                    setWrongLine(null);
                    setPhase('code');
                }
            } else {
                next = { line: codeRequestLine(sent.problem), detail: null, openWeb: false };
            }
        } catch (error) {
            console.warn('[code] not sent', error instanceof Error ? error.name : 'unknown');
            next = { line: COMMIT_FAILED, detail: null, openWeb: false };
        }
        if (mounted.current) {
            setBusy(false);
            setShown(next);
        }
    };

    const field = readCodeField(codeText);
    /** What the boxes say is wrong: what was typed, else the last wrong code. */
    const fieldError = field.hint ?? wrongLine;

    const signIn = async (typed: string) => {
        if (busy || origin === null || readCodeField(typed).code === null) {
            return;
        }
        setBusy(true);
        setShown(null);
        let next: Shown | null = null;
        let startOver = false;
        let wrongCode = false;
        try {
            const own = new AbortController();
            redeeming.current = own;
            const redeemed = await codeFlow().redeem({ origin, typed, logo, signal: own.signal });
            if (redeemed.kind === 'no-request') {
                startOver = true;
                next = { line: CODE_REQUEST_GONE, detail: null, openWeb: false };
            } else if (redeemed.kind === 'outcome') {
                startOver = redeemed.startOver;
                wrongCode = isWrongCode(redeemed.outcome);
                next = await settle(redeemed.outcome, say, (problem) => codeRefusal(problem).line);
            }
        } catch (error) {
            console.warn('[code] sign-in failed', error instanceof Error ? error.name : 'unknown');
            next = { line: COMMIT_FAILED, detail: null, openWeb: false };
        }
        if (!mounted.current) {
            return;
        }
        setBusy(false);
        if (startOver) {
            setPending(null);
            setCodeText('');
            setWrong(0);
            setWrongLine(null);
            setPhase('email');
        } else if (wrongCode && next !== null) {
            // A wrong code: the field empties for the next try, and the line under it says how many
            // are left.
            setCodeText('');
            setWrong(wrong + 1);
            setWrongLine(codeWrongLine(wrong + 1));
            next = null;
        }
        setShown(next?.line == null ? null : next);
    };

    // A whole code goes as soon as nothing else is going and the request is in hand, through the
    // latest `signIn` (a link's code can come before the pending request is read).
    const latestSignIn = useRef(signIn);
    useLayoutEffect(() => {
        latestSignIn.current = signIn;
    });
    useEffect(() => {
        if (queued === null || busy || phase !== 'code' || pending === null) {
            return;
        }
        setQueued(null);
        void latestSignIn.current(queued);
    }, [queued, busy, phase, pending]);

    const changeCode = (text: string) => {
        // The boxes keep the keyboard while a code goes (a field turned off would drop it, and on
        // Android not take it back), so keys pressed meanwhile are let go here.
        if (busy) {
            return;
        }
        const whole = codeToSubmit(codeText, text);
        setCodeText(text);
        if (text !== '') {
            setWrongLine(null);
        }
        if (whole !== null) {
            setShown(null);
            setQueued(text);
        }
    };

    const anotherEmail = () => {
        if (busy) {
            return;
        }
        setShown(null);
        setPending(null);
        setCodeText('');
        setWrong(0);
        setWrongLine(null);
        setPhase('email');
        codeFlow()
            .clear()
            .catch((error: unknown) =>
                console.warn('[code] pending not cleared', error instanceof Error ? error.name : 'unknown'),
            );
    };

    return (
        <Screen testID="sign-in-code-screen" centered edges={['right', 'bottom', 'left']}>
            <Text accessibilityRole="header" variant="heading" className="text-center">
                {say(
                    phase === 'code'
                        ? codeStepTitle(channel)
                        : name === ''
                          ? gettingIn('actions.sign-in')
                          : gettingIn('code.title', { name }),
                )}
            </Text>
            {origin === null ? null : (
                <WorkspaceHost host={params?.host ?? hostOf(origin)} testID="sign-in-code-host" />
            )}
            {phase === 'loading' ? <ActivityIndicator accessibilityLabel={say(gettingIn('actions.loading'))} /> : null}
            {phase === 'gone' ? (
                <Banner tone="error" testID="sign-in-code-gone">
                    {say(CODE_REQUEST_GONE)}
                </Banner>
            ) : null}
            {phase === 'email' ? (
                <>
                    <Field
                        label={say(gettingIn('actions.email'))}
                        hint={say(codeEmailHint(channel))}
                        value={email}
                        onChangeText={setEmail}
                        keyboardType="email-address"
                        autoCapitalize="none"
                        autoCorrect={false}
                        autoComplete="email"
                        textContentType="username"
                        returnKeyType="send"
                        onSubmitEditing={() => void send(email)}
                        editable={!busy}
                        testID="sign-in-code-email"
                    />
                    <Button
                        label={say(gettingIn('code.send'))}
                        onPress={() => void send(email)}
                        busy={busy}
                        disabled={email.trim() === ''}
                        testID="sign-in-code-send"
                    />
                </>
            ) : null}
            {phase === 'code' && pending !== null ? (
                <>
                    <Text variant="subheadline" tone="muted" className="text-center" testID="sign-in-code-sent">
                        {say(codeSentLine(channel, pending.email))}
                    </Text>
                    <CodeBoxes
                        label={say(gettingIn('actions.code'))}
                        hint={field.hint === null && wrongLine === null ? say(CODE_FIELD_HINT) : undefined}
                        error={fieldError === null ? undefined : say(fieldError)}
                        value={codeText}
                        onChangeText={changeCode}
                        groups={SIGN_IN_CODE_GROUPS}
                        symbols="letters"
                        maxLength={24}
                        onSubmitEditing={() => void signIn(codeText)}
                        busy={busy}
                        autoFocus
                        testID="sign-in-code-field"
                    />
                    {busy ? (
                        <View
                            className="flex-row items-center justify-center gap-2"
                            accessible
                            accessibilityLabel={say(gettingIn('actions.signing-in'))}
                            accessibilityLiveRegion="polite"
                            testID="sign-in-code-busy"
                        >
                            <ActivityIndicator size="small" />
                            <Text variant="subheadline" tone="muted">
                                {say(gettingIn('actions.signing-in-now'))}
                            </Text>
                        </View>
                    ) : null}
                    <Button
                        variant="secondary"
                        label={say(sendAgainLabel(waitSeconds))}
                        onPress={() => void send(pending.email)}
                        disabled={busy || waitSeconds > 0}
                        testID="sign-in-code-again"
                    />
                    <Button
                        variant="ghost"
                        label={say(gettingIn('code.another-email'))}
                        onPress={anotherEmail}
                        disabled={busy}
                        testID="sign-in-code-another"
                    />
                </>
            ) : null}
            {shown?.line == null ? null : (
                <Banner tone="error" testID="sign-in-code-problem">
                    {say(shown.line)}
                </Banner>
            )}
            {shown?.detail == null ? null : (
                <Text variant="footnote" tone="muted" className="self-stretch" testID="sign-in-code-detail">
                    {shown.detail}
                </Text>
            )}
        </Screen>
    );
}
