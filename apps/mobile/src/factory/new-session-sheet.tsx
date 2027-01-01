import { StackActions, useNavigation, usePreventRemove, useRoute } from '@react-navigation/native';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Platform, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { pageSheetTopInset } from '../navigation/presets';
import type { BacklogAnswer } from '../net/factory/backlog';
import type { BrokerConnection } from '../net/factory/waiting';
import type { StartRequest, WorkList } from '../net/factory/work';
import { useActionMenu } from '../screens/action-menu';
import { Banner, GroupedCard, RowSeparator, ROW_INSET, Screen, Text } from '../ui';

import { useConnection } from './connection';
import { FailureBanners } from './failure-banners';
import { RETRY } from './failure-view';
import {
    currentChoices,
    currentProject,
    kindChoices,
    KIND_AUTO,
    NO_REPO_WHY,
    PLACEMENT_NOTE,
    profileFolders,
    projectMenu,
    projectStartProblem,
    PROJECTS_NOTE,
    type StartChoices,
    startedTask,
    STARTING_LATE,
    STARTING_NOTE,
    STARTING_POLL_MS,
    STARTING_WAIT_MS,
    startPlace,
    type StartWatch,
} from './new-session-view';
import { FactoryButton, FactoryField, PickerRow } from './phone-ui';
import { profileChoiceNames } from './profile-words';
import { DISCARD_SESSION, DISCARD_SESSION_QUESTION, newSessionLeave } from './sessions-view';
import { useBacklog } from './use-backlog';
import { useStart } from './use-start';
import { useWork } from './use-work';
import { startProblem } from './work-view';

// New session (board N2): the page sheet + opens on the Sessions tab. Cancel, its title and Start in
// its own top row; what it should do first; then the profile, the project (the board's Project row: a backlog
// stream the broker has a repo for, started in a new worktree, socio-228) or, from an older broker, a folder that
// profile has used, and the kind, each a picker (the start route's fields, BROKER.md). The board's goal and task
// pickers wait on /api/projects, and Runs on (N3) on a start route that can choose an account or a machine:
// the broker places the task on an account with room. Start replaces this sheet (and only this sheet)
// with the new task's chat (N4). While a start is out the sheet stays; while it holds a draft, Cancel,
// the swipe down and Back ask first (N5). A start the factory is still making (a new worktree can outlast the
// plugin's wait) says so and looks for the task in the work list, then opens it; past a while it offers Retry.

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
    // The backlog names the projects; read only once the broker has projects to start (an older one has none).
    const projects = list?.projects !== null && list?.projects !== undefined;
    const backlog = useBacklog(connection, projects);
    const backlogAnswer = backlog.state.kind === 'loading' ? null : backlog.state.list;
    return (
        <Form
            connection={connection}
            list={list}
            backlog={backlogAnswer}
            backlogReading={projects && backlog.state.kind === 'loading'}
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
    backlog,
    backlogReading,
    failure,
    done,
    onState,
    started,
    onCancel,
    ask,
}: {
    readonly connection: BrokerConnection;
    readonly list: WorkList | null;
    /** The backlog, whose streams are the projects a start may name; null before it reads. */
    readonly backlog: BacklogAnswer | null;
    readonly backlogReading: boolean;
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
    // A start sent and not answered: what to look for in the work list, and whether the wait ran out.
    const [watch, setWatch] = useState<(StartWatch & { readonly late: boolean; readonly round: number }) | null>(null);
    const before = useRef<ReadonlySet<string>>(new Set());
    const pending = (request: StartRequest) =>
        setWatch({ profile: request.profile, goal: request.goal, before: before.current, late: false, round: 0 });
    const { busy, problem, start } = useStart(connection, { started, done, pending });
    // Every choice is checked against the list as it reads now: a refresh can take any of them away.
    const { profile: chosenProfile, cwd: chosenCwd, kind } = currentChoices(list, chosen);
    const place = startPlace(list, backlog, backlogReading);
    const project = currentProject(place, chosen.project);
    const folders = profileFolders(list, chosenProfile);
    const choiceNames = profileChoiceNames(profiles.map((candidate) => candidate.label));
    const looking = watch !== null && !watch.late;
    const locked = busy || looking;
    const draft = goal.trim() !== '';
    useEffect(() => {
        // Once a start was sent, leaving loses nothing: the task starts or it doesn't.
        onState({ draft: draft && watch === null, busy });
    }, [onState, draft, busy, watch]);
    // While it looks: the work list read again every few seconds, until the task shows or the wait runs out.
    const round = watch?.round;
    // Read through a ref: a new `done` from a re-render must not restart the wait.
    const reread = useRef(done);
    useEffect(() => {
        reread.current = done;
    }, [done]);
    useEffect(() => {
        if (!looking) {
            return;
        }
        const poll = setInterval(() => void reread.current(), STARTING_POLL_MS);
        const late = setTimeout(
            () => setWatch((was) => (was === null || was.round !== round ? was : { ...was, late: true })),
            STARTING_WAIT_MS,
        );
        return () => {
            clearInterval(poll);
            clearTimeout(late);
        };
    }, [looking, round]);
    const found = watch === null ? null : startedTask(list, watch);
    useEffect(() => {
        if (found !== null) {
            setGoal('');
            started(found);
        }
    }, [found, started]);
    const missing =
        place.by === 'project'
            ? projectStartProblem(chosenProfile, project, goal)
            : startProblem(chosenProfile, chosenCwd, goal);
    const go = () => {
        if (chosenProfile === null || missing !== null || locked) {
            return;
        }
        const base = { profile: chosenProfile, goal: goal.trim(), ...(kind === null ? {} : { kind }) };
        let request: StartRequest;
        if (place.by === 'project') {
            if (project === null) {
                return;
            }
            request = { ...base, project: project.id };
        } else {
            if (chosenCwd === null) {
                return;
            }
            request = { ...base, cwd: chosenCwd };
        }
        before.current = new Set((list?.tasks ?? []).map((task) => task.id));
        setWatch(null);
        void start(request, () => setGoal(''));
    };
    const pick = (title: string, options: readonly { name: string; label: string }[], chose: (name: string) => void) =>
        ask.open({ title, actions: options, onAction: chose });
    return (
        <>
            <Header
                onCancel={onCancel}
                cancelDisabled={busy}
                start={{ onPress: go, disabled: missing !== null || looking, busy: locked, hint: missing }}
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
                editable={!locked}
                testID="new-session-goal"
            />
            <GroupedCard testID="new-session-choices">
                <PickerRow
                    title="Profile"
                    value={chosenProfile === null ? null : (choiceNames.get(chosenProfile) ?? chosenProfile)}
                    hint="Chooses whose accounts run it."
                    disabled={locked || profiles.length === 0}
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
                {place.by === 'project' ? (
                    <PickerRow
                        title="Project"
                        value={project === null ? (place.reading ? 'Reading…' : null) : project.name}
                        hint="Chooses the project; the task starts in a fresh worktree of its repo."
                        disabled={locked || place.projects.length === 0}
                        onPress={() =>
                            pick('Project', projectMenu(place), (id) => setChosen((was) => ({ ...was, project: id })))
                        }
                        testID="new-session-project"
                    />
                ) : (
                    <PickerRow
                        title="Folder"
                        value={chosenCwd}
                        hint="Chooses a folder this profile has worked in."
                        disabled={locked || folders.length === 0}
                        onPress={() =>
                            pick(
                                'Folder',
                                folders.map((folder) => ({ name: folder, label: folder })),
                                (cwd) =>
                                    setChosen((was) =>
                                        chosenProfile === null
                                            ? was
                                            : { ...was, folder: { profile: chosenProfile, cwd } },
                                    ),
                            )
                        }
                        testID="new-session-folder"
                    />
                )}
                <RowSeparator inset={ROW_INSET} />
                <PickerRow
                    title="Kind"
                    value={kind ?? KIND_AUTO}
                    hint="Chooses how big a task the factory plans for."
                    disabled={locked || list === null}
                    onPress={() =>
                        pick('Kind', kindChoices(list), (name) =>
                            setChosen((was) => ({ ...was, kind: name === KIND_AUTO ? null : name })),
                        )
                    }
                    testID="new-session-kind"
                />
            </GroupedCard>
            {place.by === 'project' && project !== null && !project.repo ? (
                <Text variant="meta" testID="new-session-no-repo">
                    {NO_REPO_WHY}
                </Text>
            ) : null}
            {place.by === 'project' ? <Text variant="meta">{PROJECTS_NOTE}</Text> : null}
            <Text variant="meta">{PLACEMENT_NOTE}</Text>
            {(busy && place.by === 'project') || looking ? (
                <Banner tone="info" testID="new-session-starting">
                    {STARTING_NOTE}
                </Banner>
            ) : null}
            {watch?.late === true ? (
                <Banner
                    tone="info"
                    testID="new-session-starting-late"
                    action={{
                        label: RETRY,
                        onPress: () => {
                            setWatch((was) => (was === null ? was : { ...was, late: false, round: was.round + 1 }));
                            void done();
                        },
                    }}
                >
                    {STARTING_LATE}
                </Banner>
            ) : null}
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
        </>
    );
}
