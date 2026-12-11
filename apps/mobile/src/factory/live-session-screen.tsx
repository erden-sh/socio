import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useNativeBar } from '../navigation/native-bar';
import { type FactorySession, loadSessionText, replyToSession } from '../net/factory/sessions';
import type { BrokerConnection } from '../net/factory/waiting';
import { Banner, Screen, Text, usePullToRefresh } from '../ui';

import type { FactoryStack } from './chat-screen';
import { useConnection } from './connection';
import { FactoryButton, FactoryField } from './phone-ui';
import { rowTime, sessionRows } from './sessions-view';
import { useSessions } from './use-sessions';

// An interactive session (a Sessions row that isn't a broker task): its state, its whole last message
// (`GET /api/session?id=`) and a reply into it (`POST /api/session-send`). The broker keeps no history
// for these sessions, so there is no chat, info or tool details to show.

const EDGES = ['right', 'bottom', 'left'] as const;

export const HANDED_OVER = 'Handed over. The session reads it when it next looks.';
export const SESSION_GONE = 'This session has ended.';

export function LiveSessionScreen({ route }: Pick<NativeStackScreenProps<FactoryStack, 'LiveSession'>, 'route'>) {
    const connection = useConnection();
    return connection === null ? (
        <Screen testID="live-session-screen" edges={EDGES} centered>
            <Banner tone="info">Sign in to the factory to see this session.</Banner>
        </Screen>
    ) : (
        <ConnectedSession connection={connection} id={route.params.id} />
    );
}

function ConnectedSession({ connection, id }: { readonly connection: BrokerConnection; readonly id: string }) {
    const { state, refresh } = useSessions(connection);
    const list = state.kind === 'loading' ? null : state.list;
    const session = list?.sessions.find((candidate) => candidate.id === id) ?? null;
    const row = session === null ? null : (sessionRows(null, [session], null)[0] ?? null);
    const [text, setText] = useState<string | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    const since = session?.since ?? null;
    useEffect(() => {
        const abort = new AbortController();
        loadSessionText(connection, { id }, abort.signal).then(
            (whole) => {
                setText(whole);
                setProblem(null);
            },
            (error: unknown) => {
                if (!abort.signal.aborted) {
                    setProblem(error instanceof Error ? error.message : 'The factory could not be reached.');
                }
            },
        );
        return () => abort.abort();
        // Read the whole message again when the session moves on (its state's time changes).
    }, [connection, id, since]);
    const refreshControl = usePullToRefresh(refresh);
    useNativeBar({ title: session?.name ?? 'Session' });
    return (
        <Screen testID="live-session-screen" edges={EDGES} refreshControl={refreshControl}>
            {state.kind === 'failed' ? <Banner tone="error">{state.message}</Banner> : null}
            {list !== null && session === null ? <Banner tone="info">{SESSION_GONE}</Banner> : null}
            {row === null || list === null ? null : (
                <View className="gap-1">
                    <Text variant="meta" weight="semibold">
                        {row.state}
                    </Text>
                    <Text variant="meta">
                        {[row.who, rowTime(row, list.now)].filter((part) => part !== '').join(' · ')}
                    </Text>
                </View>
            )}
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            {session === null ? null : <Text>{text ?? session.text}</Text>}
            {session?.reply === true ? <Reply connection={connection} session={session} done={refresh} /> : null}
        </Screen>
    );
}

function Reply({
    connection,
    session,
    done,
}: {
    readonly connection: BrokerConnection;
    readonly session: FactorySession;
    readonly done: () => Promise<void>;
}) {
    const [draft, setDraft] = useState('');
    const [busy, setBusy] = useState(false);
    const [said, setSaid] = useState<{ readonly tone: 'info' | 'error'; readonly text: string } | null>(null);
    const send = async () => {
        setBusy(true);
        setSaid(null);
        const failure = await replyToSession(connection, session, draft.trim()).then(
            () => null,
            (error: unknown) => (error instanceof Error ? error.message : 'That did not go through.'),
        );
        if (failure === null) {
            setDraft('');
            setSaid({ tone: 'info', text: HANDED_OVER });
        } else {
            setSaid({ tone: 'error', text: failure });
        }
        setBusy(false);
        await done();
    };
    return (
        <View className="gap-2" testID="live-session-reply">
            <FactoryField label="Reply" value={draft} onChangeText={setDraft} multiline editable={!busy} />
            {said === null ? null : <Banner tone={said.tone}>{said.text}</Banner>}
            <FactoryButton label="Send reply" busy={busy} disabled={draft.trim() === ''} onPress={() => void send()} />
        </View>
    );
}
