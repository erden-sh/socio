import { useEffect, useState } from 'react';
import { Linking, View } from 'react-native';

import { type BrokerConnection, sendSigninCode, type WaitingSignin } from '../net/factory/waiting';
import { Banner, Text } from '../ui';

import { FactoryButton, FactoryCard, FactoryField } from './phone-ui';
import {
    brokerNow,
    nextTick,
    OPEN_SIGNIN,
    pastedCode,
    SIGNIN_CODE_LABEL,
    SIGNIN_EXPIRED,
    SIGNIN_NO_PAGE,
    SIGNIN_WORD,
    signinExpired,
    signinTimeLeft,
    signinTitle,
} from './signin-view';

/**
 * An account that needs a Claude sign-in (factory-316): who, why, how long the page stays good, the
 * sign-in page in the system browser on a tap (never by itself), and the code it shows, pasted back
 * here, which sends itself.
 */
export function SigninCard({
    item,
    now,
    connection,
    done,
}: {
    readonly item: WaitingSignin;
    readonly now: number;
    readonly connection: BrokerConnection;
    readonly done: () => Promise<void>;
}) {
    const [code, setCode] = useState('');
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    // The broker's clock moves on between reads: the phone counts from when this list arrived.
    const [readAt, setReadAt] = useState(() => ({ listNow: now, at: Date.now() }));
    const [deviceNow, setDeviceNow] = useState(() => Date.now());
    if (readAt.listNow !== now) {
        setReadAt({ listNow: now, at: Date.now() });
    }
    const clock = brokerNow(now, readAt.at, deviceNow);
    const wait = nextTick(item, clock);
    useEffect(() => {
        if (wait === null) {
            return undefined;
        }
        const timer = setTimeout(() => setDeviceNow(Date.now()), wait);
        return () => clearTimeout(timer);
    }, [wait, clock]);
    const expired = signinExpired(item, clock);
    const left = signinTimeLeft(item, clock);
    const send = async (text: string) => {
        setBusy(true);
        setProblem(null);
        const failure = await sendSigninCode(connection, item, text).then(
            () => null,
            (error: unknown) => (error instanceof Error ? error.message : 'That did not go through.'),
        );
        setProblem(failure);
        setBusy(false);
        if (failure === null) {
            await done();
        }
    };
    const open = () => {
        if (item.url !== null) {
            void Linking.openURL(item.url).catch(() => setProblem(SIGNIN_NO_PAGE));
        }
    };
    return (
        <FactoryCard className="gap-2 rounded-3xl p-4" testID={`inbox-signin-${item.account}`}>
            <View className="flex-row items-center gap-2">
                <Text variant="footnote" weight="semibold" tone="primary">
                    {SIGNIN_WORD}
                </Text>
                <Text variant="footnote" tone="muted" className="flex-1" numberOfLines={1}>
                    {item.account}
                </Text>
                {left === null ? null : (
                    <Text variant="footnote" tone={expired ? 'destructive' : 'muted'}>
                        {left}
                    </Text>
                )}
            </View>
            <Text variant="body" weight="semibold">
                {signinTitle(item)}
            </Text>
            {item.goal === '' ? null : <Text tone="muted">{item.goal}</Text>}
            {item.text === '' ? null : (
                <Text variant="footnote" tone="muted">
                    {item.text}
                </Text>
            )}
            {expired ? (
                <Text tone="muted">{SIGNIN_EXPIRED}</Text>
            ) : item.url === null ? (
                <Text tone="muted">{SIGNIN_NO_PAGE}</Text>
            ) : (
                <>
                    <FactoryButton
                        label={OPEN_SIGNIN}
                        variant="tinted"
                        icon="external-link"
                        onPress={open}
                        testID={`inbox-signin-${item.account}-open`}
                    />
                    <FactoryField
                        label={SIGNIN_CODE_LABEL}
                        placeholder="Paste the code"
                        value={code}
                        editable={!busy}
                        autoCapitalize="none"
                        autoCorrect={false}
                        // Return sends what's in the field again, say after a refusal: no Send button.
                        returnKeyType="send"
                        onSubmitEditing={() => {
                            if (code.trim() !== '' && !busy) {
                                void send(code);
                            }
                        }}
                        onChangeText={(next) => {
                            const pasted = pastedCode(code, next);
                            setCode(next);
                            if (pasted !== null) {
                                void send(pasted);
                            }
                        }}
                        testID={`inbox-signin-${item.account}-code`}
                    />
                </>
            )}
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
        </FactoryCard>
    );
}
