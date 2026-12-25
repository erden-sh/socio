import { Linking, View } from 'react-native';

import { MarkdownView } from '../screens/chat-markdown';
import { useToneColor } from '../theme/native-colors';
import { AppSymbol, Text } from '../ui';

import { TapRow } from './phone-ui';
import { TranscriptImageRow } from './transcript-image';
import { outsideLink, transcriptMarkdown } from './transcript-markdown';
import { CUT_MESSAGE, diffCounts, groupLabel, groupLine, type ToolGroup, type TranscriptRow } from './transcript-view';

// An interactive session's transcript rows (board S2): the person's messages as bubbles on the right,
// the model's as text at full width (both in Markdown, Socio's chat renderer without a workspace;
// links open in the system browser), notes as a quiet line, and each run of tool calls as a card with
// its icon, what it did, what it acted on and a chevron, which opens its details (S5); a picture as its
// thumbnail (transcript-image.tsx). A run with a
// failed call has its icon and its count in the destructive tone.

export function TranscriptRowView({
    row,
    session,
    onOpenTools,
}: {
    readonly row: TranscriptRow;
    /** The session whose pictures an image row reads. */
    readonly session: string;
    readonly onOpenTools: (key: string) => void;
}) {
    switch (row.kind) {
        case 'message':
            return row.who === 'user' ? (
                <View className="max-w-[85%] gap-1 self-end rounded-2xl bg-user-bubble px-4 py-2">
                    <MessageMarkdown text={row.text} surface="own" />
                    {row.more ? (
                        <Text tone="on-bubble" variant="meta">
                            {CUT_MESSAGE}
                        </Text>
                    ) : null}
                </View>
            ) : (
                <View className="gap-1">
                    <MessageMarkdown text={row.text} />
                    {row.more ? (
                        <Text variant="meta" tone="muted">
                            {CUT_MESSAGE}
                        </Text>
                    ) : null}
                </View>
            );
        case 'note':
            return (
                <Text variant="meta" tone={row.failed ? 'destructive' : 'muted'} className="text-center">
                    {row.text}
                </Text>
            );
        case 'tools':
            return <ToolRow group={row.group} onPress={() => onOpenTools(row.key)} />;
        case 'image':
            // Keyed by the picture, so a reset that puts another picture under the same row starts it afresh.
            return <TranscriptImageRow key={`${session}\n${row.image ?? ''}`} row={row} session={session} />;
    }
}

function MessageMarkdown({ text, surface }: { readonly text: string; readonly surface?: 'own' }) {
    return (
        <MarkdownView
            markdown={transcriptMarkdown(text)}
            origin={null}
            onLink={openOutside}
            selectable
            {...(surface === undefined ? {} : { surface })}
        />
    );
}

function openOutside(href: string) {
    const url = outsideLink(href);
    if (url !== null) {
        Linking.openURL(url).catch((error: unknown) => console.warn('[factory] link not opened', error));
    }
}

function ToolRow({ group, onPress }: { readonly group: ToolGroup; readonly onPress: () => void }) {
    const failed = group.failed > 0;
    const counts = diffCounts(group.added, group.removed);
    const line = groupLine(group);
    const addedColor = useToneColor('emerald');
    const removedColor = useToneColor('rose');
    return (
        <TapRow
            onPress={onPress}
            label={groupLabel(group)}
            hint="Shows what these tools did"
            testID={`transcript-tools:${group.key}`}
        >
            <View className="flex-row items-center gap-3">
                <View
                    className={
                        failed
                            ? 'size-8 items-center justify-center rounded-lg bg-tone-rose-tint'
                            : 'size-8 items-center justify-center rounded-lg bg-muted'
                    }
                >
                    <AppSymbol name={group.icon} size={16} color={failed ? 'destructive' : 'muted-foreground'} />
                </View>
                <View className="min-w-0 flex-1 gap-0.5">
                    <View className="flex-row flex-wrap items-baseline gap-x-2">
                        <Text weight="semibold">{group.title}</Text>
                        {counts === null ? null : (
                            <Text variant="meta">
                                <Text variant="meta" style={{ color: addedColor }}>{`+${group.added}`}</Text>{' '}
                                <Text variant="meta" style={{ color: removedColor }}>{`−${group.removed}`}</Text>
                            </Text>
                        )}
                    </View>
                    {line === '' ? null : (
                        <Text variant="meta" tone={failed ? 'destructive' : 'muted'} numberOfLines={1}>
                            {line}
                        </Text>
                    )}
                </View>
                <AppSymbol name="chevron-right" size={16} color="muted-foreground" />
            </View>
        </TapRow>
    );
}
