import { StackActions, useNavigation, usePreventRemove, useRoute } from '@react-navigation/native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { pageSheetTopInset } from '../navigation/presets';
import type { BrokerConnection } from '../net/factory/waiting';
import { useActionMenu } from '../screens/action-menu';
import { Banner, Screen, Text } from '../ui';

import { useConnection } from './connection';
import { FactoryButton } from './phone-ui';
import { DISCARD_SESSION, DISCARD_SESSION_QUESTION, newSessionLeave } from './sessions-view';
import { useWork } from './use-work';
import { StartTask } from './work-screen';

// New session (board N2, for now): the page sheet + opens on the Sessions tab. Until the New session
// flow (N1–N5) brings the project, goal and Runs on pickers, it holds the start form the Work screen
// had: a profile, a folder it has used, and what to do. Start replaces this sheet (and only this
// sheet) with the new task's chat (N4). While a start is out the sheet stays; while it holds a draft,
// Cancel, the swipe down and Back ask first (N5).

const EDGES = ['right', 'bottom', 'left'] as const;

export function NewSessionSheet() {
    const connection = useConnection();
    const navigation = useNavigation();
    const route = useRoute();
    const insets = useSafeAreaInsets();
    const ask = useActionMenu();
    const [form, setForm] = useState({ draft: false, busy: false });
    const [startedTask, setStartedTask] = useState<string | null>(null);
    const mounted = useRef(true);
    useEffect(
        () => () => {
            mounted.current = false;
        },
        [],
    );
    const leave = newSessionLeave(form);
    usePreventRemove(leave !== 'go', ({ data }) => {
        // Start's own hand-over to the chat passes.
        if (data.action.type === 'REPLACE') {
            navigation.dispatch(data.action);
            return;
        }
        if (leave === 'wait') {
            return; // A start is out: the sheet stays until it answers.
        }
        ask.open({
            title: DISCARD_SESSION_QUESTION,
            actions: [DISCARD_SESSION],
            onAction: () => navigation.dispatch(data.action),
        });
    });
    // Replace this sheet, in its own navigator, once the start has answered and the sheet still shows.
    useEffect(() => {
        if (startedTask === null) {
            return;
        }
        const state = navigation.getState();
        if (state === undefined || !state.routes.some((candidate) => candidate.key === route.key)) {
            return;
        }
        navigation.dispatch({
            ...StackActions.replace('Chat', { task: startedTask }),
            source: route.key,
            target: state.key,
        });
    }, [navigation, route.key, startedTask]);
    const onStarted = useCallback((task: string) => {
        if (mounted.current) {
            setStartedTask(task);
        }
    }, []);
    return (
        <Screen testID="new-session-sheet" edges={EDGES}>
            <View
                className="flex-row items-center gap-3"
                style={{ paddingTop: pageSheetTopInset(Platform.OS, insets.top) }}
            >
                <FactoryButton
                    label="Cancel"
                    variant="secondary"
                    disabled={form.busy}
                    onPress={() => navigation.goBack()}
                />
                <Text accessibilityRole="header" weight="semibold" className="min-w-0 flex-1 text-center">
                    New session
                </Text>
                {/* Balances Cancel so the title stays centered. */}
                <View className="w-20" />
            </View>
            {connection === null ? (
                <Banner tone="info">Sign in to the factory to start a session.</Banner>
            ) : (
                <ConnectedStart connection={connection} onState={setForm} started={onStarted} />
            )}
            {ask.element}
        </Screen>
    );
}

function ConnectedStart({
    connection,
    onState,
    started,
}: {
    readonly connection: BrokerConnection;
    readonly onState: (state: { readonly draft: boolean; readonly busy: boolean }) => void;
    readonly started: (task: string) => void;
}) {
    const { state, refresh } = useWork(connection);
    const list = state.kind === 'loading' ? null : state.list;
    return (
        <>
            {state.kind === 'failed' ? <Banner tone="error">{state.message}</Banner> : null}
            {list === null ? null : list.profiles.length === 0 ? (
                <Banner tone="info">No account profile here may start work from the phone.</Banner>
            ) : (
                <StartTask connection={connection} list={list} done={refresh} started={started} onState={onState} />
            )}
        </>
    );
}
