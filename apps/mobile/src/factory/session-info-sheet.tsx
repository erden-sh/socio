import { useNavigation } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Fragment, useState } from 'react';
import { View } from 'react-native';

import type { BrokerConnection } from '../net/factory/waiting';
import { cancelTask } from '../net/factory/work';
import { useActionMenu } from '../screens/action-menu';
import { Banner, GroupedCard, RowSeparator, ROW_INSET, Text } from '../ui';

import type { FactoryStack } from './chat-screen';
import { useConnection } from './connection';
import { submitThenClose } from './inbox-view';
import { FactoryButton } from './phone-ui';
import { SESSION_GONE, sessionInfo, STOP_SESSION, STOP_SESSION_QUESTION } from './session-info-view';
import { SheetBody, SheetHead } from './sheet-parts';
import { useAccounts } from './use-accounts';
import { useWaiting } from './use-waiting';
import { useWork } from './use-work';
import { SIGN_IN_NEEDED } from './waiting-view';

// A task's info (board S3): a form sheet at the medium height over its chat, opened from the chat's
// title. It reads the task from the live work list, so a task that ended while it shows loses its
// Stop. Stop asks first, then closes the sheet if it still shows; a failure keeps it open and says why.

type Props = Pick<NativeStackScreenProps<FactoryStack, 'SessionInfo'>, 'route'>;

export function SessionInfoSheet({ route }: Props) {
    const connection = useConnection();
    if (connection === null) {
        return (
            <SheetBody testID="session-info">
                <Banner tone="info">{SIGN_IN_NEEDED}</Banner>
            </SheetBody>
        );
    }
    return <ConnectedInfo connection={connection} task={route.params.task} />;
}

function ConnectedInfo({ connection, task }: { readonly connection: BrokerConnection; readonly task: string }) {
    const navigation = useNavigation();
    const work = useWork(connection);
    const accounts = useAccounts(connection);
    const waiting = useWaiting(connection);
    const ask = useActionMenu();
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const list = work.state.kind === 'loading' ? null : work.state.list;
    const listed = list?.tasks.find((candidate) => candidate.id === task);
    if (list === null || listed === undefined) {
        return (
            <SheetBody testID="session-info">
                {work.state.kind === 'failed' ? <Banner tone="error">{work.state.message}</Banner> : null}
                {list === null ? null : (
                    <Text tone="muted" className="text-center">
                        {SESSION_GONE}
                    </Text>
                )}
            </SheetBody>
        );
    }
    const accountList = accounts.state.kind === 'loading' ? null : accounts.state.list;
    const waitingList = waiting.state.kind === 'loading' ? null : waiting.state.list;
    const info = sessionInfo(listed, accountList, waitingList, Date.now());
    const stop = async () => {
        setBusy(true);
        setProblem(null);
        const failure = await submitThenClose(
            () => cancelTask(connection, listed),
            navigation,
            () => void work.refresh(),
        );
        setBusy(false);
        setProblem(failure);
    };
    return (
        <SheetBody testID="session-info">
            <SheetHead title={info.title} subtitle={info.subtitle} />
            <GroupedCard testID="session-info-rows">
                {info.rows.map((row, index) => (
                    <Fragment key={row.label}>
                        {index === 0 ? null : <RowSeparator inset={ROW_INSET} />}
                        <View
                            accessible
                            accessibilityLabel={`${row.label}: ${row.value}`}
                            className="min-h-12 flex-row items-center justify-between gap-3 px-4 py-3"
                        >
                            <Text>{row.label}</Text>
                            <Text tone="muted" numberOfLines={1} className="min-w-0 shrink text-right">
                                {row.value}
                            </Text>
                        </View>
                    </Fragment>
                ))}
            </GroupedCard>
            {info.usageTitle === null ? null : (
                <View className="gap-1 rounded-3xl border border-border bg-card p-4" accessible>
                    <Text weight="semibold">{info.usageTitle}</Text>
                    {info.usage.map((line) => (
                        <Text key={line} variant="meta">
                            {line}
                        </Text>
                    ))}
                </View>
            )}
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            {info.canStop ? (
                <FactoryButton
                    label="Stop"
                    variant="destructive"
                    disabled={busy}
                    onPress={() =>
                        ask.open({
                            title: STOP_SESSION_QUESTION,
                            actions: [STOP_SESSION],
                            onAction: () => void stop(),
                        })
                    }
                />
            ) : null}
            {ask.element}
        </SheetBody>
    );
}
