import { useNavigation } from '@react-navigation/native';
import type { StaticScreenProps } from '@react-navigation/native';
import { View } from 'react-native';

import { MODULE_IDS } from '@socio/shared/modules';

import { GONE } from '../chat/approval-card';
import { useSay } from '../i18n/use-t';
import { useCollections, useHasWorkspaceScope, useLiveQuery, useSyncOnFocus, useSyncRefresh } from '../live';
import { useNativeBar } from '../navigation/native-bar';
import {
    APPROVALS_INTRO,
    approvalsList,
    NO_DECISIONS,
    NOTHING_WAITING,
    READ_WHEN_ONLINE,
    READING_REQUEST,
    RECENT_TITLE,
    REQUEST_TITLE,
} from '../shell/approvals';
import { moduleEntry, moduleTitleLine } from '../shell/modules';
import { Screen, Text, usePullToRefresh } from '../ui';

import { ApprovalCardById, useChatApprovals } from './approval-card';
import { MODULE_ICONS } from './module-icons';
import { PageIntro, StatusBanners } from './shell-parts';

// The approvals list and one request's page (src/shell/approvals.ts says
// which show, in what order), each card the chat's approval card, with its
// watch, Deny, Approve, Open details (the ApprovalDetails sheet) and Undo:
// - `ApprovalsScreen`, `/approvals`, from the Inbox's See all and More: the
//   requests waiting, then the recent decisions. The approvals kind is in
//   view while it shows, so it is pulled every 60 s.
// - `ApprovalScreen`, `/approvals/:id`, from an Inbox row or a link (a
//   notice's, Telegram's): the one request, read at once when the device
//   doesn't hold it; "This request isn't there any more." when the server
//   says so (someone else's request reads the same).

const SYNCED = ['approvals'] as const;
const MODULE = moduleEntry(MODULE_IDS.approvals);
const EDGES = ['right', 'bottom', 'left'] as const;

export function ApprovalsScreen() {
    const say = useSay();
    useNativeBar({ title: say(moduleTitleLine(MODULE)), tone: MODULE.tone });
    return useHasWorkspaceScope() ? (
        <ScopedApprovals />
    ) : (
        <Screen testID="approvals-screen" edges={EDGES}>
            {null}
        </Screen>
    );
}

/** The list with pull to refresh: it pulls the approvals kind now. */
function ScopedApprovals() {
    const refreshControl = usePullToRefresh(useSyncRefresh(SYNCED));
    return (
        <Screen testID="approvals-screen" edges={EDGES} refreshControl={refreshControl}>
            <ApprovalsList />
        </Screen>
    );
}

function ApprovalsList() {
    const say = useSay();
    const collections = useCollections();
    const navigation = useNavigation();
    useSyncOnFocus(SYNCED);
    const { data: rows } = useLiveQuery({ query: (q) => q.from({ approval: collections.approvals }) });
    const list = approvalsList(rows);
    const ids = [...list.waiting, ...list.recent].map((view) => view.id);
    const approvals = useChatApprovals(
        ids,
        () => {},
        (id) => navigation.navigate('ApprovalDetails', { id }),
    );
    return (
        <>
            <StatusBanners />
            <PageIntro
                subtitle={say(APPROVALS_INTRO)}
                subtitleLines={0}
                tile={{ tone: MODULE.tone, icon: MODULE_ICONS[MODULE.icon] }}
                testID="approvals-heading"
            />
            <View className="gap-2" testID="approvals-waiting">
                <Text accessibilityRole="header" variant="footnote" weight="medium" tone="muted">
                    {say(list.waitingTitle)}
                </Text>
                {list.waiting.length === 0 ? (
                    <Text variant="subheadline" tone="muted">
                        {say(NOTHING_WAITING)}
                    </Text>
                ) : (
                    list.waiting.map((view) => (
                        <ApprovalCardById
                            key={view.id}
                            id={view.id}
                            approvals={approvals}
                            testID={`approval-${view.id}`}
                        />
                    ))
                )}
            </View>
            <View className="gap-2" testID="approvals-recent">
                <Text accessibilityRole="header" variant="footnote" weight="medium" tone="muted">
                    {say(RECENT_TITLE)}
                </Text>
                {list.recent.length === 0 ? (
                    <Text variant="subheadline" tone="muted">
                        {say(NO_DECISIONS)}
                    </Text>
                ) : (
                    list.recent.map((view) => (
                        <ApprovalCardById
                            key={view.id}
                            id={view.id}
                            approvals={approvals}
                            testID={`approval-${view.id}`}
                        />
                    ))
                )}
            </View>
        </>
    );
}

export function ApprovalScreen({ route }: StaticScreenProps<{ id: string }>) {
    const say = useSay();
    useNativeBar({ title: say(REQUEST_TITLE) });
    return (
        <Screen testID="approval-screen" edges={EDGES}>
            {useHasWorkspaceScope() ? <OneApproval id={route.params.id} /> : null}
        </Screen>
    );
}

function OneApproval({ id }: { id: string }) {
    const say = useSay();
    const navigation = useNavigation();
    const approvals = useChatApprovals(
        [id],
        () => {},
        (requestId) => navigation.navigate('ApprovalDetails', { id: requestId }),
    );
    const known = approvals.views.has(id);
    const waitingWord = approvals.context(id).blocked === 'offline' ? READ_WHEN_ONLINE : READING_REQUEST;
    return (
        <>
            <StatusBanners />
            {known ? (
                <ApprovalCardById id={id} approvals={approvals} testID="approval-request" />
            ) : (
                <Text
                    variant="subheadline"
                    tone="muted"
                    accessibilityLiveRegion="polite"
                    testID="approval-request-state"
                >
                    {say(approvals.gone.has(id) ? GONE : waitingWord)}
                </Text>
            )}
        </>
    );
}
