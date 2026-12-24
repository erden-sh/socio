import { useNavigation } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import * as Clipboard from 'expo-clipboard';
import { useState, useSyncExternalStore } from 'react';
import { Share, View } from 'react-native';

import { transcriptReaderFor } from '../net/factory/transcript';
import type { BrokerConnection } from '../net/factory/waiting';
import { useToneColor } from '../theme/native-colors';
import { Banner, Text } from '../ui';

import type { FactoryStack } from './chat-screen';
import { useConnection } from './connection';
import { FailureBanners } from './failure-banners';
import { transcriptState } from './live-session-screen';
import { FactoryButton, WideBox } from './phone-ui';
import { SheetBody } from './sheet-parts';
import {
    type DetailSection,
    detailsText,
    type DiffLine,
    diffText,
    findGroup,
    SHOWN_DIFF_LINES,
    type TextBlock,
    type ToolDetails,
    toolDetails,
    transcriptRows,
} from './transcript-view';

// A run of tool calls' details (board S5): a sheet at the medium height that drags to large, over the
// session, opened from a tool row. One card per call: what it acted on, then its input, its diff (an
// edit's, from the call's own input) and its output, each cut to its first lines with Show all, and
// copyable whole. A failed call's output is drawn in the destructive tone. It reads the session's
// transcript reader, so it shows what the screen under it shows and follows its reads.

type Props = Pick<NativeStackScreenProps<FactoryStack, 'ToolDetails'>, 'route'>;

export const GROUP_GONE = 'These tools are no longer in what this phone has read of the session.';
export const FAILED = 'Failed';
export const COPY = 'Copy';
export const COPIED = 'Copied';

export function ToolDetailsSheet({ route }: Props) {
    const connection = useConnection();
    if (connection === null) {
        return (
            <SheetBody testID="tool-details">
                <Banner tone="info">Sign in to the factory to see this session.</Banner>
            </SheetBody>
        );
    }
    return <ConnectedDetails connection={connection} session={route.params.session} group={route.params.group} />;
}

function ConnectedDetails({
    connection,
    session,
    group,
}: {
    readonly connection: BrokerConnection;
    readonly session: string;
    readonly group: string;
}) {
    const reader = transcriptReaderFor(connection, session);
    const view = useSyncExternalStore(reader.subscribe, reader.get);
    const found = findGroup(transcriptRows(view.items), group);
    // A read that failed since says so over what this phone last read, with when it read it.
    const failure = <FailureBanners states={[transcriptState(view)]} />;
    if (found === null) {
        return (
            <SheetBody testID="tool-details">
                {failure}
                <Text tone="muted" className="text-center">
                    {GROUP_GONE}
                </Text>
            </SheetBody>
        );
    }
    const details = toolDetails(found, Date.now());
    return (
        <SheetBody testID="tool-details">
            <DetailsHead details={details} />
            {failure}
            {details.sections.map((section) => (
                <Section key={section.key} section={section} />
            ))}
        </SheetBody>
    );
}

/**
 * The sheet's head (board S5): ✕ closes it, the title and "+7 −1 · 35 min ago" in the middle, and Share
 * sends what the calls did as text (the commands, the diffs) through the system's share sheet.
 */
function DetailsHead({ details }: { readonly details: ToolDetails }) {
    const navigation = useNavigation();
    return (
        <View className="flex-row items-center gap-2">
            <FactoryButton
                label="Close"
                icon="x"
                iconOnly
                variant="secondary"
                onPress={() => navigation.goBack()}
                testID="tool-details-close"
            />
            <View className="min-w-0 flex-1 items-center gap-0.5">
                <Text variant="headline" numberOfLines={1} accessibilityRole="header">
                    {details.title}
                </Text>
                {details.subtitle === '' ? null : (
                    <Text variant="footnote" tone="muted" numberOfLines={1}>
                        {details.subtitle}
                    </Text>
                )}
            </View>
            <FactoryButton
                label="Share"
                icon="share"
                iconOnly
                variant="secondary"
                onPress={() => {
                    Share.share({ message: detailsText(details) }).catch(() => {});
                }}
                testID="tool-details-share"
            />
        </View>
    );
}

function Section({ section }: { readonly section: DetailSection }) {
    const destructive = useToneColor('rose');
    return (
        <View
            className="gap-3 rounded-3xl border border-border bg-card p-4"
            testID={`tool-details-call:${section.key}`}
        >
            <View className="flex-row items-start gap-3">
                {section.path ? (
                    // A path keeps its start and its file's name: a long one is cut in its middle.
                    <Text weight="semibold" className="min-w-0 flex-1" numberOfLines={1} ellipsizeMode="middle">
                        {section.heading}
                    </Text>
                ) : (
                    <Text weight="semibold" className="min-w-0 flex-1" numberOfLines={3} selectable>
                        {section.heading}
                    </Text>
                )}
                {section.badge === null ? null : <Badge text={section.badge} />}
                {section.failed ? (
                    <Text variant="meta" weight="semibold" style={{ color: destructive }}>
                        {FAILED}
                    </Text>
                ) : null}
            </View>
            {section.input === null ? null : <Block block={section.input} testID={`tool-input:${section.key}`} />}
            {section.diff === null ? null : <Diff diff={section.diff} />}
            {section.output === null ? null : <Block block={section.output} testID={`tool-output:${section.key}`} />}
            {section.notes.map((note) => (
                <Text key={note} variant="meta" tone="muted">
                    {note}
                </Text>
            ))}
        </View>
    );
}

/** "+3 −1", each count in its tone. */
function Badge({ text }: { readonly text: string }) {
    const added = useToneColor('emerald');
    const removed = useToneColor('rose');
    const [plus, minus] = text.split(' ');
    return (
        <Text variant="meta" weight="semibold">
            <Text variant="meta" weight="semibold" style={{ color: added }}>
                {plus}
            </Text>{' '}
            <Text variant="meta" weight="semibold" style={{ color: removed }}>
                {minus}
            </Text>
        </Text>
    );
}

/** Copies `text` whole; its label says Copied once the clipboard has it. */
function CopyButton({ text, testID }: { readonly text: string; readonly testID?: string }) {
    const [copied, setCopied] = useState(false);
    return (
        <FactoryButton
            label={copied ? COPIED : COPY}
            icon="copy"
            variant="secondary"
            onPress={() => {
                Clipboard.setStringAsync(text).then(
                    () => setCopied(true),
                    () => setCopied(false),
                );
            }}
            {...(testID === undefined ? {} : { testID })}
        />
    );
}

function Block({ block, testID }: { readonly block: TextBlock; readonly testID: string }) {
    const [all, setAll] = useState(false);
    return (
        <View className="gap-2">
            <View
                className={
                    block.error
                        ? 'rounded-xl border border-destructive bg-tone-rose-tint px-3 py-2'
                        : 'rounded-xl bg-muted px-3 py-2'
                }
            >
                <WideBox testID={testID}>
                    <Text mono variant="meta" tone={block.error ? 'destructive' : 'default'} selectable>
                        {all ? block.text : block.shown}
                    </Text>
                </WideBox>
            </View>
            <View className="flex-row flex-wrap gap-2">
                {block.hiddenLines > 0 ? (
                    <FactoryButton
                        label={all ? 'Show less' : `Show all (${block.hiddenLines} more lines)`}
                        variant="ghost"
                        onPress={() => setAll(!all)}
                    />
                ) : null}
                <CopyButton text={block.text} testID={`${testID}-copy`} />
            </View>
        </View>
    );
}

/** A diff's lines with a key each: lines repeat and have no id, and a diff never reorders, so its place names it. */
const numbered = (lines: readonly DiffLine[]) => lines.map((line, at) => ({ line, key: `line-${at}` }));

const MARK: Readonly<Record<DiffLine['kind'], string>> = { add: '+', del: '-', same: ' ' };

function Diff({ diff }: { readonly diff: readonly DiffLine[] }) {
    const [all, setAll] = useState(false);
    const shown = all ? diff : diff.slice(0, SHOWN_DIFF_LINES);
    const hidden = diff.length - shown.length;
    return (
        <View className="gap-2">
            <View className="overflow-hidden rounded-xl bg-muted py-1">
                <WideBox>
                    <View className="min-w-full">
                        {numbered(shown).map(({ line, key }) => (
                            <View
                                key={key}
                                className={
                                    line.kind === 'add'
                                        ? 'bg-tone-emerald-tint px-3'
                                        : line.kind === 'del'
                                          ? 'bg-tone-rose-tint px-3'
                                          : 'px-3'
                                }
                            >
                                <Text mono variant="meta" selectable>
                                    {`${MARK[line.kind]} ${line.text}`}
                                </Text>
                            </View>
                        ))}
                    </View>
                </WideBox>
            </View>
            <View className="flex-row flex-wrap gap-2">
                {hidden > 0 || all ? (
                    <FactoryButton
                        label={all ? 'Show less' : `Show all (${hidden} more lines)`}
                        variant="ghost"
                        onPress={() => setAll(!all)}
                    />
                ) : null}
                <CopyButton text={diffText(diff)} />
            </View>
        </View>
    );
}
