import type { StaticScreenProps } from '@react-navigation/native';
import { useNavigation } from '@react-navigation/native';
import { useEffect, useRef, useState } from 'react';
import { Alert, Linking, type TextInputInstance, View } from 'react-native';
import { useKeyboardState } from 'react-native-keyboard-controller';

import type { SocialProvider, WorkspaceManifest } from '@socio/shared/device-sign-in';
import { characterFor } from '@socio/shared/mascot';

import type { SheetStart } from '../data/sheet-sign-ins';
import { hasCommitGuard, type SignInOutcome } from '../data/sign-in-flow';
import type { NativeFailure, SocialSignInOutcome } from '../data/social-sign-in';
import { useSay } from '../i18n/use-t';
import { gettingIn, type Words } from '../i18n/words';
import { routeInVariant } from '../navigation/routes';
import { AbortedError } from '../net/errors';
import { signInManifest, signInWays } from '../net/sheet-sign-in';
import type { SignInProblem } from '../net/sign-in';
import { codeButtonLabel, codeChannel } from '../net/sign-in-codes';
import {
    otherPersonCopy,
    sheetButtonLabel,
    signInCopy,
    signInFooter,
    UNFINISHED,
    WELCOME_HEADLINE,
    welcomeLine,
} from '../net/sign-in-copy';
import {
    nativeFailedLine,
    nativeUnavailableLine,
    NO_GOOGLE_ACCOUNT,
    socialProblemLine,
    socialSignInLine,
} from '../net/social-copy';
import { socialWays } from '../net/social-sign-in';
import { readWorkspaceManifest } from '../platform/add-workspace';
import { HAS_SHEET, sheetSignIns } from '../platform/sheet-sign-in';
import { signIn } from '../platform/sign-in';
import {
    showsTestAccount,
    socialBuildWith,
    socialSignIn,
    TEST_ACCOUNTS,
    testAccountOf,
} from '../platform/social-sign-in';
import { BUILD_VARIANT } from '../platform/variant';
import { Banner, Button, Field, LOCAL_ART_MAX, LocalAvatar, Screen, Text } from '../ui';

import type { ConfirmWorkspaceParams } from './confirm-workspace';
import { PrivacyLink } from './legal-links';
import { SocialButtons } from './social-buttons';
import { WorkspaceHost } from './workspace-host';

// Signing in with an email and a password, after Confirm. The
// workspace's host from the URL stays in view. Every refusal is worded from the
// copy table (net/sign-in-copy.ts), never the server's text; test builds add the
// status and code under it. "Forgot password?" shows only when the workspace's
// `methods.emailReset` is on, and opens the workspace's web sign-in page, which has
// the reset form. No sign-up is offered, whatever `methods.signUp` says: accounts
// come only from an admin's invite (owner decision 2026-11-16; Google Play's
// account-deletion rule), so a newcomer is pointed at their invite link. Someone
// else's copy of the workspace on the phone asks first (Cancel is the default). A
// commit refreshes the root gate, which shows the shell.
//
// The ways in come from the manifest (`signInWays`), laid out as the web's sign-in lays them
// out (CB-589): the buttons first, full width, then one "or" over the password form unless the
// workspace turned passwords off. The sheet's button opens the system sign-in sheet (passkeys,
// SSO, whatever the web offers) when the workspace has it and this build has a sheet, worded as
// the web's (`sheetButtonLabel`): "Sign in with a passkey" above Google and Apple, as the web
// lists its passkey first, else "Sign in with SSO" under them, where the web lists its providers. A callback the sheet brings back opens
// SheetSignIn, which redeems and commits it; Cancel in the sheet changes nothing.
// With neither, the screen sends the person to the web. A sign-in code by the manifest's
// channel, "Email me a code" or "Send a code to my Telegram", opens SignInCode.
//
// Its header is the web's (the owner, 2026-11-18): the web's default Local, as the empty
// state draws it (ui/empty-state.tsx) at the largest size its art is drawn
// (LOCAL_ART_MAX, so it stays sharp), "Welcome back." in the web's h1, and "Sign in
// to <workspace>." under it. The Local steps aside while the keyboard is up, so the
// form fits a small phone (an iPhone SE) above it.

export type SignInParams = ConfirmWorkspaceParams;

/** This build is a test build (development or preview). */
const TEST_BUILD = routeInVariant('Diagnostics', BUILD_VARIANT);

export const COMMIT_FAILED = gettingIn('sign-in.commit-failed');

/** The sheet couldn't open or come back (the sheet's `failed`). */
export const SHEET_FAILED = gettingIn('sign-in.sheet-failed');
/** The sheet came back, but its sign-in was no longer waiting (expired, or not this sign-in's). */
export const SHEET_NOT_FINISHED = gettingIn('sign-in.not-finished');

/** This build has no sheet after all (a Personal Team build). */
export const SHEET_UNAVAILABLE = gettingIn('sign-in.sheet-unavailable');
/** The workspace offers nothing this build can carry out. */
export const NO_WAY_IN = gettingIn('sign-in.no-way-in');

const OPEN_IN_BROWSER = gettingIn('actions.open-in-browser');

/** A line said in the person's language (`useSay`'s). */
export type Say = (line: Words) => string;

/** What the screen shows for an outcome that didn't sign in; `line` null when nothing shows (a Cancel). */
export interface Shown {
    readonly line: Words | null;
    readonly detail: string | null;
    readonly openWeb: boolean;
}

/** Asks before another person's copy is removed; resolves true on confirm. Cancel, back and a tap outside are Cancel. */
function confirmOtherPerson(unsent: number | null, say: Say): Promise<boolean> {
    const copy = otherPersonCopy(unsent);
    return new Promise((resolve) => {
        Alert.alert(
            say(copy.title),
            say(copy.message),
            [
                { text: say(copy.cancel), style: 'cancel', onPress: () => resolve(false) },
                { text: say(copy.confirm), style: 'destructive', onPress: () => resolve(true) },
            ],
            { cancelable: true, onDismiss: () => resolve(false) },
        );
    });
}

/**
 * What the screen shows for an outcome that didn't sign in; null once signed in. `line` words a
 * refusal (the sign-in codes' own words); `say` words the another-person question.
 */
export async function settle(
    outcome: SignInOutcome,
    say: Say,
    line: (problem: SignInProblem) => Words = (problem) => signInCopy(problem).message,
): Promise<Shown | null> {
    switch (outcome.kind) {
        case 'committed':
            return null;
        case 'problem': {
            const copy = signInCopy(outcome.problem);
            const words = line(outcome.problem);
            const detail = [
                outcome.problem.status === null ? null : `HTTP ${outcome.problem.status}`,
                outcome.problem.code,
            ]
                .filter((part) => part !== null)
                .join(' · ');
            return {
                line: words,
                detail: TEST_BUILD && detail !== '' ? detail : null,
                openWeb: copy.action === 'open-web',
            };
        }
        case 'other-person':
            if (await confirmOtherPerson(outcome.unsent, say)) {
                return settle(await outcome.confirm(), say, line);
            }
            await outcome.cancel();
            return { line: null, detail: null, openWeb: false };
        case 'unfinished':
            return { line: UNFINISHED, detail: null, openWeb: false };
        case 'commit-failed':
            console.warn('[sign-in] commit failed', outcome.error.step, outcome.error.rolledBack);
            return { line: COMMIT_FAILED, detail: TEST_BUILD ? `step ${outcome.error.step}` : null, openWeb: false };
        case 'email-code':
            // Only a Google or Apple redeem answers it, and signInWithSocial turns it into its own kind.
            return { line: COMMIT_FAILED, detail: null, openWeb: false };
    }
}

/** What the screen shows after the sheet, or null for nothing (a callback, Cancel). */
function sheetShown(start: SheetStart): Shown | null {
    switch (start.kind) {
        case 'callback':
        case 'cancelled':
            return null;
        case 'refused':
            // The reason's kind only (expired, host, state…), never a value.
            return { line: SHEET_NOT_FINISHED, detail: TEST_BUILD ? start.reason : null, openWeb: false };
        case 'unavailable':
            return { line: SHEET_UNAVAILABLE, detail: null, openWeb: true };
        case 'failed':
            return {
                line: SHEET_FAILED,
                detail: TEST_BUILD ? [start.reason, start.detail].filter(Boolean).join(' · ') : null,
                openWeb: false,
            };
    }
}

/** The line for the phone's own Google or Apple sign-in that gave no token. */
export function nativeShown(provider: SocialProvider, failure: NativeFailure): Shown {
    const line =
        failure.kind === 'no-account'
            ? NO_GOOGLE_ACCOUNT
            : failure.kind === 'unavailable'
              ? nativeUnavailableLine(provider)
              : nativeFailedLine(provider);
    return { line, detail: TEST_BUILD && 'reason' in failure ? failure.reason : null, openWeb: false };
}

/** What the screen shows after Google or Apple, or null for nothing (signed in, the person's Cancel). */
async function socialShown(provider: SocialProvider, outcome: SocialSignInOutcome, say: Say): Promise<Shown | null> {
    switch (outcome.kind) {
        case 'cancelled':
            return null;
        case 'native':
            return nativeShown(provider, outcome.failure);
        case 'start-refused': {
            const { problem } = outcome;
            const detail = [problem.status === null ? null : `HTTP ${problem.status}`, problem.code]
                .filter((part) => part !== null)
                .join(' · ');
            return {
                line: socialProblemLine(provider, problem, 'signin'),
                detail: TEST_BUILD && detail !== '' ? detail : null,
                openWeb: false,
            };
        }
        case 'signed':
            return settle(outcome.outcome, say, (problem) => socialSignInLine(provider, problem));
        case 'email-code':
            // The code screen opens; nothing shows here.
            return null;
    }
}

/** Runs `change` (a field's new value), and resolves once the next frame has drawn it. */
export function fieldDrawn(change: () => void): Promise<void> {
    change();
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

export function SignInScreen({ route }: StaticScreenProps<SignInParams>) {
    const { origin, host, name, logo, methods } = route.params;
    const navigation = useNavigation();
    const say = useSay();
    const [manifest, setManifest] = useState<WorkspaceManifest | null>(route.params.manifest ?? null);
    const ways = signInWays(manifest, HAS_SHEET);
    const sheet = ways.includes('sheet');
    const password = ways.includes('password');
    const channel = ways.includes('code') ? codeChannel(manifest) : null;
    const [socialBusy, setSocialBusy] = useState<SocialProvider | null>(null);
    const [testAccount, setTestAccount] = useState('');
    const [shownBySocial, setShownBySocial] = useState(false);
    const social = socialWays(manifest, socialBuildWith(testAccountOf(testAccount)));
    const footer = signInFooter(methods, password);
    const [email, setEmail] = useState('');
    const [secret, setSecret] = useState('');
    /** A commit guard runs on this sign-in, or turned it away (GuardForm). */
    const [guarding, setGuarding] = useState(false);
    const passwordField = useRef<TextInputInstance>(null);
    const [busy, setBusy] = useState(false);
    const [shown, setShown] = useState<Shown | null>(null);
    const controller = useRef<AbortController | null>(null);
    const keyboard = useKeyboardState((state) => state.isVisible);

    useEffect(() => () => controller.current?.abort(), []);

    // Signing in again comes with no manifest: read it, so the sheet is offered there too. Until it
    // comes, or when it can't be read, the password form shows as before.
    useEffect(() => {
        if (route.params.manifest != null) {
            return;
        }
        const reading = new AbortController();
        signInManifest(null, () => readWorkspaceManifest(origin, reading.signal)).then(
            (read) => {
                if (!reading.signal.aborted) {
                    setManifest(read);
                }
            },
            () => undefined,
        );
        return () => reading.abort();
    }, [origin, route.params.manifest]);

    const openWeb = () => {
        Linking.openURL(`${origin}/`).catch((error: unknown) => console.warn('[sign-in] browser not opened', error));
    };

    const submit = async () => {
        if (busy || email.trim() === '' || secret === '') {
            return;
        }
        const own = new AbortController();
        controller.current = own;
        const typed = secret;
        if (hasCommitGuard()) {
            // A build's check (the factory app's plugin check) may cover the form or turn the sign-in away. The
            // field is emptied, and made no password field, before the form goes busy: busy makes it read-only,
            // which ends its editing, and iOS takes the password to offer for saving as it does (socio-188).
            await fieldDrawn(() => {
                setGuarding(true);
                setSecret('');
            });
        }
        setBusy(true);
        setShown(null);
        setShownBySocial(false);
        let next: Shown | null;
        try {
            next = await settle(
                await signIn({
                    origin,
                    email,
                    password: typed,
                    logo,
                    manifest,
                    signal: own.signal,
                    // The build's check let the sign-in on: the password is back before the commit takes the
                    // form away (GuardForm, socio-188).
                    guardForm: {
                        passed: () =>
                            fieldDrawn(() => {
                                setGuarding(false);
                                setSecret(typed);
                            }),
                    },
                }),
                say,
            );
        } catch (error) {
            if (error instanceof AbortedError || own.signal.aborted) {
                return;
            }
            console.warn('[sign-in] failed', error instanceof Error ? error.name : 'unknown');
            next = { line: COMMIT_FAILED, detail: null, openWeb: false };
        }
        if (own.signal.aborted) {
            return;
        }
        setBusy(false);
        setShown(next?.line == null ? null : next);
    };

    const continueInSheet = async () => {
        if (busy) {
            return;
        }
        setBusy(true);
        setShown(null);
        setShownBySocial(false);
        let start: SheetStart;
        try {
            start = await sheetSignIns.start({ origin, name, logo, manifest });
        } catch (error) {
            console.warn('[sign-in] sheet failed', error instanceof Error ? error.name : 'unknown');
            start = { kind: 'failed', reason: 'error', detail: null };
        }
        setBusy(false);
        if (start.kind === 'callback' && start.taken) {
            navigation.navigate('SheetSignIn');
            return;
        }
        setShown(sheetShown(start));
    };

    const continueWithSocial = async (provider: SocialProvider) => {
        if (busy) {
            return;
        }
        const own = new AbortController();
        controller.current = own;
        setBusy(true);
        setSocialBusy(provider);
        setShown(null);
        setShownBySocial(true);
        let next: Shown | null;
        let codeSent = false;
        try {
            const outcome = await socialSignIn({
                provider,
                origin,
                logo,
                manifest,
                signal: own.signal,
                testAccount: testAccountOf(testAccount),
            });
            codeSent = outcome.kind === 'email-code';
            next = await socialShown(provider, outcome, say);
        } catch (error) {
            if (error instanceof AbortedError || own.signal.aborted) {
                return;
            }
            console.warn('[sign-in] social sign-in failed', error instanceof Error ? error.name : 'unknown');
            next = { line: COMMIT_FAILED, detail: null, openWeb: false };
        }
        if (own.signal.aborted) {
            return;
        }
        setBusy(false);
        setSocialBusy(null);
        setShown(next?.line == null ? null : next);
        if (codeSent) {
            // The challenge waits in memory (platform/social-sign-in.ts); the params carry only the host.
            navigation.navigate('SocialCode', { origin, host });
        }
    };

    // A Google or Apple refusal shows under its buttons, the other ways' with the form.
    const problemView = (
        <>
            {shown?.line == null ? null : (
                <Banner
                    tone="error"
                    testID="sign-in-problem"
                    action={shown.openWeb ? { label: say(OPEN_IN_BROWSER), onPress: openWeb } : undefined}
                >
                    {say(shown.line)}
                </Banner>
            )}
            {shown?.detail == null ? null : (
                <Text variant="footnote" tone="muted" className="self-stretch" testID="sign-in-detail">
                    {shown.detail}
                </Text>
            )}
        </>
    );

    // The web's order: a passkey above Google and Apple, a sign-in provider (SSO) under them.
    const sheetFirst = manifest?.methods.passkey === true;
    // Buttons over the form get one "or" between them and it, as on the web.
    const buttonsAbove = sheet || social.length > 0 || channel !== null;
    const sheetButton = (
        <View className="self-stretch">
            <Button
                label={say(sheetButtonLabel(manifest?.methods))}
                icon={sheetFirst ? 'key-round' : undefined}
                onPress={() => void continueInSheet()}
                busy={busy && socialBusy === null}
                testID="sign-in-sheet"
            />
        </View>
    );

    return (
        <Screen testID="sign-in-screen" centered edges={['right', 'bottom', 'left']}>
            <View className="items-center gap-2" testID="sign-in-welcome">
                {keyboard ? null : (
                    <LocalAvatar character={characterFor()} size={LOCAL_ART_MAX} testID="sign-in-local" />
                )}
                <Text accessibilityRole="header" variant="heading" className="text-center">
                    {say(WELCOME_HEADLINE)}
                </Text>
                <Text variant="subheadline" tone="muted" className="text-center" testID="sign-in-welcome-line">
                    {say(welcomeLine(name))}
                </Text>
            </View>
            <WorkspaceHost host={host} testID="sign-in-host" />
            {sheet && sheetFirst ? sheetButton : null}
            <SocialButtons
                providers={social}
                busy={socialBusy}
                disabled={busy}
                onPress={(provider) => void continueWithSocial(provider)}
            />
            {sheet && !sheetFirst ? sheetButton : null}
            {channel === null ? null : (
                <View className="self-stretch">
                    <Button
                        variant={password || sheet ? 'secondary' : 'primary'}
                        label={say(codeButtonLabel(channel))}
                        onPress={() =>
                            navigation.navigate('SignInCode', { origin, host, name, logo, methods, manifest, channel })
                        }
                        disabled={busy}
                        testID="sign-in-code"
                    />
                </View>
            )}
            {shownBySocial ? problemView : null}
            {TEST_ACCOUNTS && showsTestAccount(manifest) ? (
                // Development builds only: a made-up account stands in for Google and Apple (e2e/fake-cloud.mjs).
                <Field
                    label={say(gettingIn('sign-in.test-account.label'))}
                    hint={say(gettingIn('sign-in.test-account.hint'))}
                    value={testAccount}
                    onChangeText={setTestAccount}
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!busy}
                    testID="sign-in-test-account"
                />
            ) : null}
            {buttonsAbove && password ? (
                <Text variant="subheadline" tone="muted" className="text-center" testID="sign-in-or">
                    {say(gettingIn('sign-in.or'))}
                </Text>
            ) : null}
            {password ? (
                <>
                    <Field
                        label={say(gettingIn('actions.email'))}
                        value={email}
                        onChangeText={setEmail}
                        keyboardType="email-address"
                        autoCapitalize="none"
                        autoCorrect={false}
                        autoComplete="email"
                        textContentType="username"
                        returnKeyType="next"
                        submitBehavior="submit"
                        onSubmitEditing={() => passwordField.current?.focus()}
                        editable={!busy}
                        testID="sign-in-email"
                    />
                    <Field
                        ref={passwordField}
                        label={say(gettingIn('sign-in.password'))}
                        value={secret}
                        onChangeText={(text) => {
                            // Typing again after a refusal: a password field again.
                            setGuarding(false);
                            setSecret(text);
                        }}
                        secureTextEntry
                        autoCapitalize="none"
                        autoCorrect={false}
                        // While a commit guard runs, and after it turned the sign-in away, no password field, so iOS
                        // doesn't offer to save it (socio-188). A pass or typing again makes it one again.
                        autoComplete={guarding ? 'off' : 'current-password'}
                        textContentType={guarding ? 'none' : 'password'}
                        returnKeyType="go"
                        // With a commit guard, Return keeps the field editing until it is emptied (Socio's builds
                        // keep the default, blur and submit), so iOS never takes the password on Return (socio-188).
                        submitBehavior={hasCommitGuard() ? 'submit' : 'blurAndSubmit'}
                        onSubmitEditing={() => void submit()}
                        editable={!busy}
                        testID="sign-in-password"
                    />
                </>
            ) : null}
            {ways.length === 0 && social.length === 0 ? (
                <Banner tone="error" testID="sign-in-no-way" action={{ label: say(OPEN_IN_BROWSER), onPress: openWeb }}>
                    {say(NO_WAY_IN)}
                </Banner>
            ) : null}
            {shownBySocial ? null : problemView}
            {password ? (
                <Button
                    label={say(gettingIn('actions.sign-in'))}
                    onPress={() => void submit()}
                    busy={busy && socialBusy === null}
                    disabled={email.trim() === '' || secret === ''}
                    testID="sign-in-submit"
                />
            ) : null}
            {footer.forgot ? (
                <Button
                    variant="ghost"
                    label={say(gettingIn('sign-in.forgot'))}
                    onPress={openWeb}
                    testID="sign-in-forgot"
                />
            ) : null}
            <Text variant="footnote" tone="muted" className="text-center" testID="sign-in-invite">
                {say(footer.newcomer)}
            </Text>
            <PrivacyLink testID="sign-in-privacy" />
        </Screen>
    );
}
