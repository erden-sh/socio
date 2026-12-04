import type { StaticScreenProps } from '@react-navigation/native';
import { useNavigation } from '@react-navigation/native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, type TextInputInstance, View } from 'react-native';

import type { SocialCodePending } from '../data/social-sign-in';
import { useSay } from '../i18n/use-t';
import { gettingIn, type Words } from '../i18n/words';
import { routeInVariant } from '../navigation/routes';
import { AbortedError } from '../net/errors';
import type { SignInProblem } from '../net/sign-in';
import {
    NEW_CODE_SENT,
    NO_MORE_CODES,
    SIGN_IN_ANOTHER_WAY,
    SOCIAL_CODE_GONE,
    SOCIAL_CODE_HINT,
    SOCIAL_CODE_TITLE,
    socialCodeRefusal,
    socialCodeSentLine,
    socialCodeWhyLine,
    socialCodeWrongLine,
    sendNewCodeLabel,
    START_OVER,
} from '../net/social-copy';
import {
    SOCIAL_CODE_GROUPS,
    socialCanResend,
    socialCodeOf,
    socialCodeToSubmit,
    socialResendSeconds,
} from '../net/social-sign-in';
import { dropSocialCode, heldSocialCode, resendHeldSocialCode, verifyHeldSocialCode } from '../platform/social-sign-in';
import { BUILD_VARIANT } from '../platform/variant';
import { Banner, Button, CodeBoxes, Screen, Text } from '../ui';

import { COMMIT_FAILED, type Say, settle } from './sign-in';
import { WorkspaceHost } from './workspace-host';

// A Google or Apple sign-in's emailed code (CB-570, docs/specs/SOCIAL-SIGN-IN-EMAIL-CODE.md), from
// SignIn when the redeem answered `email_code_sent`. "We sent a code to the email on your account,
// a•••@example.com" (the server's masked address, as given), then the 6 digits in one group of boxes
// (`CodeBoxes`, digits only, the number pad). No submit button (the owner, 2026-11-26): the boxes
// send themselves on the 6th digit or a paste (`socialCodeToSubmit`). A right code signs in and
// commits as the redeem would have (`settle`: the same another-person question). A wrong one empties
// the boxes and says the tries left under them; a dead challenge (expired, its tries spent, the
// account changed, the provider turned off, deactivated) leaves only Start over; a 429 waits as long
// as the server says. "Send a new code" waits 30 s after each email, 3 emails a challenge at most.
// "Sign in another way" goes back to SignIn's ways in. The challenge stays in
// platform/social-sign-in.ts's memory, let go when this screen leaves; the code is in the field and
// the verify's body only.

export type SocialCodeParams = {
    readonly origin: string;
    readonly host: string;
};

/** This build is a test build (development or preview). */
const TEST_BUILD = routeInVariant('Diagnostics', BUILD_VARIANT);

interface Shown {
    readonly line: Words;
    readonly detail: string | null;
}

const detailOf = (problem: SignInProblem) => {
    const detail = [problem.status === null ? null : `HTTP ${problem.status}`, problem.code]
        .filter((part) => part !== null)
        .join(' · ');
    return TEST_BUILD && detail !== '' ? detail : null;
};

/** What a verify came to, for the screen. */
type VerifyStep =
    | { readonly kind: 'aborted' }
    | { readonly kind: 'gone' }
    | { readonly kind: 'wrong' }
    | { readonly kind: 'refused'; readonly problem: SignInProblem }
    | { readonly kind: 'failed' }
    | { readonly kind: 'shown'; readonly shown: Shown | null };

/** Checks the code and settles what it signed in (the another-person question included). */
async function verifyStep(code: string, signal: AbortSignal, say: Say): Promise<VerifyStep> {
    try {
        const outcome = await verifyHeldSocialCode(code, signal);
        if (outcome === null) {
            return { kind: 'gone' };
        }
        if (outcome.kind === 'problem') {
            return outcome.problem.kind === 'code-invalid'
                ? { kind: 'wrong' }
                : { kind: 'refused', problem: outcome.problem };
        }
        const settled = await settle(outcome, say);
        return {
            kind: 'shown',
            shown: settled?.line == null ? null : { line: settled.line, detail: settled.detail },
        };
    } catch (error) {
        if (error instanceof AbortedError || signal.aborted) {
            return { kind: 'aborted' };
        }
        console.warn('[social-code] sign-in failed', error instanceof Error ? error.name : 'unknown');
        return { kind: 'failed' };
    }
}

type ResendStep =
    | { readonly kind: 'aborted' }
    | { readonly kind: 'gone' }
    | { readonly kind: 'resent'; readonly pending: SocialCodePending }
    | { readonly kind: 'refused'; readonly problem: SignInProblem }
    | { readonly kind: 'failed' };

async function resendStep(signal: AbortSignal): Promise<ResendStep> {
    try {
        const resent = await resendHeldSocialCode(signal);
        if (resent === null) {
            return { kind: 'gone' };
        }
        return resent.kind === 'resent'
            ? { kind: 'resent', pending: resent.pending }
            : { kind: 'refused', problem: resent.problem };
    } catch (error) {
        if (error instanceof AbortedError || signal.aborted) {
            return { kind: 'aborted' };
        }
        console.warn('[social-code] no new code', error instanceof Error ? error.name : 'unknown');
        return { kind: 'failed' };
    }
}

export function SocialCodeScreen({ route }: StaticScreenProps<SocialCodeParams>) {
    const { host } = route.params;
    const navigation = useNavigation();
    const say = useSay();
    const [pending, setPending] = useState<SocialCodePending | null>(() => heldSocialCode());
    const [codeText, setCodeText] = useState('');
    const [verifying, setVerifying] = useState(false);
    const [sending, setSending] = useState(false);
    const [wrong, setWrong] = useState(0);
    const [wrongLine, setWrongLine] = useState<Words | null>(null);
    const [notice, setNotice] = useState<Words | null>(null);
    const [shown, setShown] = useState<Shown | null>(() =>
        heldSocialCode() === null ? { line: SOCIAL_CODE_GONE, detail: null } : null,
    );
    const [dead, setDead] = useState(() => heldSocialCode() === null);
    /** A 429's end, on the device clock: no code goes before it. */
    const [blockedUntil, setBlockedUntil] = useState(0);
    /** A resend's 429 end. */
    const [resendBlockedUntil, setResendBlockedUntil] = useState(0);
    const [now, setNow] = useState(() => Date.now());
    const controller = useRef<AbortController | null>(null);
    const mounted = useRef(true);
    /** The boxes' field: a new code puts the keyboard back up for it (the button sat under it). */
    const field = useRef<TextInputInstance>(null);
    const busy = verifying || sending;

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            controller.current?.abort();
        };
    }, []);

    // Leaving (Back, the swipe, Sign in another way, Start over) lets the challenge go.
    useEffect(() => navigation.addListener('beforeRemove', () => dropSocialCode()), [navigation]);

    const resendWait =
        pending === null
            ? 0
            : Math.max(
                  socialResendSeconds(pending.sentAt, now),
                  Math.max(0, Math.ceil((resendBlockedUntil - now) / 1000)),
              );
    const blockedSeconds = Math.max(0, Math.ceil((blockedUntil - now) / 1000));
    // The countdowns.
    useEffect(() => {
        if (dead || (resendWait === 0 && blockedSeconds === 0)) {
            return;
        }
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [dead, resendWait, blockedSeconds]);

    const leave = () => {
        if (navigation.canGoBack()) {
            navigation.goBack();
        }
    };

    const refused = (problem: SignInProblem, provider: SocialCodePending['provider']) => {
        const refusal = socialCodeRefusal(provider, problem);
        setShown({ line: refusal.line, detail: detailOf(problem) });
        setDead(refusal.dead);
        if (refusal.dead) {
            dropSocialCode();
        }
        return refusal;
    };

    const submit = async (code: string) => {
        if (busy || dead || pending === null || blockedSeconds > 0) {
            return;
        }
        const own = new AbortController();
        controller.current = own;
        setVerifying(true);
        setShown(null);
        setNotice(null);
        const step = await verifyStep(code, own.signal, say);
        if (step.kind === 'aborted' || !mounted.current || own.signal.aborted) {
            return;
        }
        setVerifying(false);
        if (step.kind === 'gone') {
            setDead(true);
            setShown({ line: SOCIAL_CODE_GONE, detail: null });
        } else if (step.kind === 'wrong') {
            setCodeText('');
            setWrong(wrong + 1);
            setWrongLine(socialCodeWrongLine(wrong + 1));
        } else if (step.kind === 'refused') {
            const refusal = refused(step.problem, pending.provider);
            if (refusal.waitSeconds !== null) {
                setBlockedUntil(Date.now() + refusal.waitSeconds * 1000);
                setNow(Date.now());
            }
            setCodeText('');
        } else if (step.kind === 'failed') {
            setShown({ line: COMMIT_FAILED, detail: null });
        } else {
            setShown(step.shown);
        }
    };

    const resend = async () => {
        if (busy || dead || pending === null || resendWait > 0 || !socialCanResend(pending.sends)) {
            return;
        }
        const own = new AbortController();
        controller.current = own;
        setSending(true);
        setShown(null);
        setNotice(null);
        const step = await resendStep(own.signal);
        if (step.kind === 'aborted' || !mounted.current || own.signal.aborted) {
            return;
        }
        setSending(false);
        if (step.kind === 'gone') {
            setDead(true);
            setShown({ line: SOCIAL_CODE_GONE, detail: null });
        } else if (step.kind === 'resent') {
            setPending(step.pending);
            setNow(Date.now());
            setCodeText('');
            setWrongLine(null);
            setNotice(NEW_CODE_SENT);
            field.current?.focus();
        } else if (step.kind === 'refused') {
            const refusal = refused(step.problem, pending.provider);
            if (refusal.waitSeconds !== null) {
                setResendBlockedUntil(Date.now() + refusal.waitSeconds * 1000);
                setNow(Date.now());
            }
        } else {
            setShown({ line: COMMIT_FAILED, detail: null });
        }
    };

    const changeCode = (text: string) => {
        // The boxes keep the keyboard while a code goes; keys pressed meanwhile are let go.
        if (busy) {
            return;
        }
        const whole = socialCodeToSubmit(codeText, text);
        setCodeText(text);
        if (text !== '') {
            setWrongLine(null);
        }
        if (whole !== null) {
            void submit(whole);
        }
    };

    const canResend = pending !== null && socialCanResend(pending.sends);

    return (
        <Screen testID="social-code-screen" centered edges={['right', 'bottom', 'left']}>
            <Text accessibilityRole="header" variant="heading" className="text-center">
                {say(SOCIAL_CODE_TITLE)}
            </Text>
            <WorkspaceHost host={host} testID="social-code-host" />
            {pending === null ? null : (
                <>
                    <Text variant="subheadline" className="text-center" testID="social-code-sent">
                        {say(socialCodeSentLine(pending.email))}
                    </Text>
                    <Text variant="footnote" tone="muted" className="text-center" testID="social-code-why">
                        {say(socialCodeWhyLine(pending.provider))}
                    </Text>
                </>
            )}
            {dead || pending === null ? null : (
                <>
                    <CodeBoxes
                        label={say(gettingIn('actions.code'))}
                        hint={wrongLine === null ? say(SOCIAL_CODE_HINT) : undefined}
                        error={wrongLine === null ? undefined : say(wrongLine)}
                        value={codeText}
                        onChangeText={changeCode}
                        groups={SOCIAL_CODE_GROUPS}
                        symbols="digits"
                        maxLength={12}
                        onSubmitEditing={() => {
                            const code = socialCodeOf(codeText);
                            if (code !== null) {
                                void submit(code);
                            }
                        }}
                        editable={blockedSeconds === 0}
                        busy={verifying}
                        autoFocus
                        testID="social-code-field"
                        ref={field}
                    />
                    {verifying ? (
                        <View
                            className="flex-row items-center justify-center gap-2"
                            accessible
                            accessibilityLabel={say(gettingIn('actions.signing-in'))}
                            accessibilityLiveRegion="polite"
                            testID="social-code-busy"
                        >
                            <ActivityIndicator size="small" />
                            <Text variant="subheadline" tone="muted">
                                {say(gettingIn('actions.signing-in-now'))}
                            </Text>
                        </View>
                    ) : null}
                    {notice === null ? null : (
                        <Text
                            variant="subheadline"
                            tone="muted"
                            className="text-center"
                            accessibilityLiveRegion="polite"
                            testID="social-code-notice"
                        >
                            {say(notice)}
                        </Text>
                    )}
                    <Button
                        variant="secondary"
                        label={say(sendNewCodeLabel(canResend ? resendWait : 0))}
                        onPress={() => void resend()}
                        busy={sending}
                        disabled={busy || !canResend || resendWait > 0}
                        testID="social-code-resend"
                    />
                    {canResend ? null : (
                        <Text variant="footnote" tone="muted" className="text-center" testID="social-code-no-more">
                            {say(NO_MORE_CODES)}
                        </Text>
                    )}
                    <Button
                        variant="ghost"
                        label={say(SIGN_IN_ANOTHER_WAY)}
                        onPress={leave}
                        disabled={busy}
                        testID="social-code-another-way"
                    />
                </>
            )}
            {shown === null ? null : (
                <Banner tone="error" testID="social-code-problem">
                    {say(shown.line)}
                </Banner>
            )}
            {shown?.detail == null ? null : (
                <Text variant="footnote" tone="muted" className="self-stretch" testID="social-code-detail">
                    {shown.detail}
                </Text>
            )}
            {dead ? <Button label={say(START_OVER)} onPress={leave} testID="social-code-start-over" /> : null}
        </Screen>
    );
}
