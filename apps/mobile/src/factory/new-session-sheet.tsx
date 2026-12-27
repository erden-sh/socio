import { StackActions, useNavigation, usePreventRemove, useRoute } from '@react-navigation/native';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Platform, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { pageSheetTopInset } from '../navigation/presets';
import type { BrokerConnection } from '../net/factory/waiting';
import type { WorkList } from '../net/factory/work';
import { useActionMenu } from '../screens/action-menu';
import { Banner, GroupedCard, RowSeparator, ROW_INSET, Screen, Text } from '../ui';

import { useConnection } from './connection';
import { FailureBanners } from './failure-banners';
import {
    currentChoices,
    kindChoices,
    KIND_AUTO,
    PLACEMENT_NOTE,
    profileFolders,
    type StartChoices,
} from './new-session-view';
import { FactoryButton, FactoryField, PickerRow } from './phone-ui';
import { profileChoiceNames } from './profile-words';
import { DISCARD_SESSION, DISCARD_SESSION_QUESTION, newSessionLeave } from './sessions-view';
import { useStart } from './use-start';
import { useWork } from './use-work';
import { startProblem } from './work-view';

// New session (board N2): the page sheet + opens on the Sessions tab. Cancel, its title and Start in
// its own top row; what it should do first; then the profile, a folder that profile has used, and the
// kind, each a picker (the start route's fields, BROKER.md). The board's project, goal and task pickers
// wait on /api/projects, and Runs on (N3) on a start route that can choose an account or a machine:
// the broker places the task on an account with room. Start replaces this sheet (and only this sheet)
// with the new task's chat (N4). While a start is out the sheet stays; while it holds a draft, Cancel,
// the swipe down and Back ask first (N5).

const EDGES = ['right', 'bottom', 'left'] as const;

type ActionMenu = ReturnType<typeof useActionMenu>;

export function NewSessionSheet() {
    const connection = useConnection();
    const navigation = useNavigation();
    const route = useRoute();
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
            {connection === null ? (
                <>
                    <Header onCancel={() => navigation.goBack()} cancelDisabled={false} start={null} />
                    <Banner tone="info">Sign in to the factory to start a session.</Banner>
                </>
            ) : (
                <ConnectedForm
                    connection={connection}
                    onState={setForm}
                    started={onStarted}
                    onCancel={() => navigation.goBack()}
                    ask={ask}
                />
            )}
            {ask.element}
        </Screen>
    );
}

interface StartControl {
    readonly onPress: () => void;
    readonly disabled: boolean;
    readonly busy: boolean;
    /** Why Start can't go yet, for screen readers. */
    readonly hint: string | null;
}

/** The sheet's top row: Cancel, the title, and Start (null without a form to start). */
function Header({
    onCancel,
    cancelDisabled,
    start,
}: {
    readonly onCancel: () => void;
    readonly cancelDisabled: boolean;
    readonly start: StartControl | null;
}) {
    const insets = useSafeAreaInsets();
    return (
        <View
            className="flex-row items-center gap-3"
            style={{ paddingTop: pageSheetTopInset(Platform.OS, insets.top) }}
        >
            <FactoryButton label="Cancel" variant="secondary" disabled={cancelDisabled} onPress={onCancel} />
            <Text accessibilityRole="header" weight="semibold" className="min-w-0 flex-1 text-center">
                New session
            </Text>
            {start === null ? (
                // Balances Cancel so the title stays centered.
                <View className="w-20" />
            ) : (
                <FactoryButton
                    label="Start"
                    variant="primary"
                    busy={start.busy}
                    disabled={start.disabled}
                    accessibilityHint={start.hint ?? undefined}
                    onPress={start.onPress}
                    testID="new-session-start"
                />
            )}
        </View>
    );
}

function ConnectedForm({
    connection,
    onState,
    started,
    onCancel,
    ask,
}: {
    readonly connection: BrokerConnection;
    readonly onState: (state: { readonly draft: boolean; readonly busy: boolean }) => void;
    readonly started: (task: string) => void;
    readonly onCancel: () => void;
    readonly ask: ActionMenu;
}) {
    const { state, refresh } = useWork(connection);
    const list = state.kind === 'loading' ? null : state.list;
    return (
        <Form
            connection={connection}
            list={list}
            failure={<FailureBanners states={[state]} />}
            done={refresh}
            onState={onState}
            started={started}
            onCancel={onCancel}
            ask={ask}
        />
    );
}

function Form({
    connection,
    list,
    failure,
    done,
    onState,
    started,
    onCancel,
    ask,
}: {
    readonly connection: BrokerConnection;
    readonly list: WorkList | null;
    /** What failed to read the work list (failure-banners.tsx): a quiet Retry or a red line, or nothing. */
    readonly failure: ReactNode;
    readonly done: () => Promise<void>;
    readonly onState: (state: { readonly draft: boolean; readonly busy: boolean }) => void;
    readonly started: (task: string) => void;
    readonly onCancel: () => void;
    readonly ask: ActionMenu;
}) {
    const profiles = list?.profiles ?? [];
    const [chosen, setChosen] = useState<StartChoices>({ profile: null, folder: null, kind: null });
    const [goal, setGoal] = useState('');
    const { busy, problem, start } = useStart(connection, { started, done });
    // Every choice is checked against the list as it reads now: a refresh can take any of them away.
    const { profile: chosenProfile, cwd: chosenCwd, kind } = currentChoices(list, chosen);
    const folders = profileFolders(list, chosenProfile);
    const choiceNames = profileChoiceNames(profiles.map((candidate) => candidate.label));
    const draft = goal.trim() !== '';
    useEffect(() => {
        onState({ draft, busy });
    }, [onState, draft, busy]);
    const missing = startProblem(chosenProfile, chosenCwd, goal);
    const go = () => {
        if (chosenProfile === null || chosenCwd === null || missing !== null) {
            return;
        }
        void start(
            { profile: chosenProfile, cwd: chosenCwd, goal: goal.trim(), ...(kind === null ? {} : { kind }) },
            () => setGoal(''),
        );
    };
    const pick = (title: string, options: readonly { name: string; label: string }[], chose: (name: string) => void) =>
        ask.open({ title, actions: options, onAction: chose });
    return (
        <>
            <Header
                onCancel={onCancel}
                cancelDisabled={busy}
                start={{ onPress: go, disabled: missing !== null, busy, hint: missing }}
            />
            {failure}
            {list !== null && profiles.length === 0 ? (
                <Banner tone="info">No account profile here may start work from the phone.</Banner>
            ) : null}
            <FactoryField
                label="What should it do?"
                value={goal}
                onChangeText={setGoal}
                multiline
                editable={!busy}
                testID="new-session-goal"
            />
            <GroupedCard testID="new-session-choices">
                <PickerRow
                    title="Profile"
                    value={chosenProfile === null ? null : (choiceNames.get(chosenProfile) ?? chosenProfile)}
                    hint="Chooses whose accounts run it."
                    disabled={busy || profiles.length === 0}
                    onPress={() =>
                        pick(
                            'Profile',
                            // The label is what the start request sends; a made-up one shows as "Unnamed profile".
                            profiles.map((candidate) => ({
                                name: candidate.label,
                                label: choiceNames.get(candidate.label) ?? candidate.label,
                            })),
                            (name) => setChosen((was) => ({ ...was, profile: name, folder: null })),
                        )
                    }
                    testID="new-session-profile"
                />
                <RowSeparator inset={ROW_INSET} />
                <PickerRow
                    title="Folder"
                    value={chosenCwd}
                    hint="Chooses a folder this profile has worked in."
                    disabled={busy || folders.length === 0}
                    onPress={() =>
                        pick(
                            'Folder',
                            folders.map((folder) => ({ name: folder, label: folder })),
                            (cwd) =>
                                setChosen((was) =>
                                    chosenProfile === null ? was : { ...was, folder: { profile: chosenProfile, cwd } },
                                ),
                        )
                    }
                    testID="new-session-folder"
                />
                <RowSeparator inset={ROW_INSET} />
                <PickerRow
                    title="Kind"
                    value={kind ?? KIND_AUTO}
                    hint="Chooses how big a task the factory plans for."
                    disabled={busy || list === null}
                    onPress={() =>
                        pick('Kind', kindChoices(list), (name) =>
                            setChosen((was) => ({ ...was, kind: name === KIND_AUTO ? null : name })),
                        )
                    }
                    testID="new-session-kind"
                />
            </GroupedCard>
            <Text variant="meta">{PLACEMENT_NOTE}</Text>
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
        </>
    );
}
