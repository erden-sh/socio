import { StackActions, useNavigation } from '@react-navigation/native';
import { Platform, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { pageSheetTopInset } from '../navigation/presets';
import type { BrokerConnection } from '../net/factory/waiting';
import { Banner, Screen, Text } from '../ui';

import { useConnection } from './connection';
import { FactoryButton } from './phone-ui';
import { useWork } from './use-work';
import { StartTask } from './work-screen';

// New session (board N2, for now): the page sheet + opens on the Sessions tab. Until the New session
// flow (N1–N5) brings the project, goal and Runs on pickers, it holds the start form the Work screen
// had: a profile, a folder it has used, and what to do. Start replaces the sheet with the new task's
// chat (N4).

const EDGES = ['right', 'bottom', 'left'] as const;

export function NewSessionSheet() {
    const connection = useConnection();
    const navigation = useNavigation();
    const insets = useSafeAreaInsets();
    return (
        <Screen testID="new-session-sheet" edges={EDGES}>
            <View
                className="flex-row items-center gap-3"
                style={{ paddingTop: pageSheetTopInset(Platform.OS, insets.top) }}
            >
                <FactoryButton label="Cancel" variant="secondary" onPress={() => navigation.goBack()} />
                <Text accessibilityRole="header" weight="semibold" className="min-w-0 flex-1 text-center">
                    New session
                </Text>
                {/* Balances Cancel so the title stays centered. */}
                <View className="w-20" />
            </View>
            {connection === null ? (
                <Banner tone="info">Sign in to the factory to start a session.</Banner>
            ) : (
                <ConnectedStart connection={connection} />
            )}
        </Screen>
    );
}

function ConnectedStart({ connection }: { readonly connection: BrokerConnection }) {
    const navigation = useNavigation();
    const { state, refresh } = useWork(connection);
    const list = state.kind === 'loading' ? null : state.list;
    return (
        <>
            {state.kind === 'failed' ? <Banner tone="error">{state.message}</Banner> : null}
            {list === null ? null : list.profiles.length === 0 ? (
                <Banner tone="info">No account profile here may start work from the phone.</Banner>
            ) : (
                <StartTask
                    connection={connection}
                    list={list}
                    done={refresh}
                    started={(task) => navigation.dispatch(StackActions.replace('Chat', { task }))}
                />
            )}
        </>
    );
}
