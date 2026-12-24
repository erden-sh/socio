import { useEffect, useState } from 'react';
import { ActivityIndicator, Animated, Platform, Pressable, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { runNoteText, type RunNoteRow, type TraceRow } from '../chat/transcript';
import { type StepLine, traceLineMinHeight } from '../chat/turn-trace';
import { useSay } from '../i18n/use-t';
import { chat as words } from '../i18n/words';
import { useColors } from '../theme/scheme';
import { Button, AppSymbol, Text } from '../ui';
import { systemSpring } from '../ui/motion';

import { ReplyMarkdown } from './chat-markdown';
import { TRACE_ICONS } from './trace-icons';

// A turn's work in the transcript (CB-434; the web's TurnTrace): one quiet
// row, "Worked for 34s · 5 steps", folded until the person opens it, then
// the steps' lines in the web's words, each opening the trace sheet at its
// step (a stored turn's; the running turn's lines only show). Reasoning alone
// opens to its text. Each platform's own disclosure: iOS's chevron.forward
// turning a quarter as the row opens (a DisclosureGroup's), Android's
// Material expand chevron turning half over, with the ripple; each with the
// platform's fast spring (ui/motion.ts), at once under Reduce Motion. A run's notes beyond its stream (run-lifecycle.ts) are
// `RunNote`'s quiet lines.

const ios = Platform.OS === 'ios';
const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });
/** The chevron's turn: iOS's quarter, Material's half. */
const TURN = ios ? '90deg' : '180deg';
/** The web's 120 ms is a pointer's; a tap gets the system's own spring. */
const TURN_SPRING = systemSpring(Platform.OS, 'fast');

/** The chevron, turning as the row opens. */
function DisclosureChevron({ open }: { open: boolean }) {
    const reduceMotion = useReducedMotion();
    const [turn] = useState(() => new Animated.Value(open ? 1 : 0));
    useEffect(() => {
        if (reduceMotion) {
            turn.setValue(open ? 1 : 0);
            return;
        }
        const animation = Animated.spring(turn, { toValue: open ? 1 : 0, ...TURN_SPRING, useNativeDriver: true });
        animation.start();
        return () => animation.stop();
    }, [open, reduceMotion, turn]);
    const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', TURN] });
    return (
        <Animated.View style={{ transform: [{ rotate }] }}>
            <AppSymbol
                name={ios ? 'chevron-right' : 'chevron-down'}
                size={13}
                weight="semibold"
                color="muted-foreground"
            />
        </Animated.View>
    );
}

const FAILED = words('trace.failed');
const STOPPED = words('trace.stopped');
const RUNNING = words('trace.running');
const SHOWS_STEPS = words('trace.shows-steps');
const HIDES_STEPS = words('trace.hides-steps');
const SHOWS_DETAIL = words('trace.shows-detail');
const OPEN = words('trace.open');

/** How many of the row's steps failed. */
const failedCount = (row: TraceRow) => words('trace.failed-count', { count: row.failed });

export function TraceDisclosure({
    row,
    open,
    onToggle,
    onStep,
}: {
    row: TraceRow;
    open: boolean;
    onToggle: () => void;
    /** A stored turn's line: the sheet at that step. */
    onStep: (step: string) => void;
}) {
    const colors = useColors();
    const say = useSay();
    const opens = row.lines.length > 0 || row.reasoning !== undefined;
    const testID = `chat-${row.id.replace(':', '-')}`;
    const spin = row.turn === null && row.icon === 'loader-circle';
    return (
        <View testID={testID} className="self-stretch">
            <Pressable
                testID={`${testID}-toggle`}
                accessibilityRole={opens ? 'button' : undefined}
                accessibilityLabel={row.failed > 0 ? `${say(row.label)}, ${say(failedCount(row))}` : say(row.label)}
                accessibilityState={opens ? { expanded: open } : undefined}
                accessibilityHint={opens ? say(open ? HIDES_STEPS : SHOWS_STEPS) : undefined}
                disabled={!opens}
                onPress={onToggle}
                android_ripple={ios ? undefined : { color: colors.muted }}
                className={
                    ios
                        ? 'min-h-11 flex-row items-center gap-1.5 self-start rounded-md px-2 py-2 active:opacity-50'
                        : 'min-h-12 flex-row items-center gap-1.5 self-start rounded-md px-2 py-2'
                }
            >
                {spin ? (
                    <ActivityIndicator
                        size="small"
                        color={colors['muted-foreground']}
                        style={{ transform: [{ scale: 0.6 }] }}
                    />
                ) : (
                    <AppSymbol name={TRACE_ICONS[row.icon]} size={13} color="muted-foreground" />
                )}
                <Text variant="footnote" tone="muted">
                    {say(row.label)}
                </Text>
                {row.failed > 0 ? (
                    <Text variant="footnote" tone="destructive">
                        · {say(failedCount(row))}
                    </Text>
                ) : null}
                {opens ? <DisclosureChevron open={open} /> : null}
            </Pressable>
            {open && row.reasoning !== undefined ? (
                <View className="mt-0.5 mb-1.5 ml-2 border-l-2 border-border pl-3">
                    <ReplyMarkdown text={row.reasoning} testID={`${testID}-reasoning`} />
                </View>
            ) : null}
            {open && row.lines.length > 0 ? (
                <View testID={`${testID}-steps`} className="mb-1.5 ml-[13px] border-l-2 border-border pl-2">
                    {row.lines.map((line) => (
                        <Line
                            key={line.id}
                            line={line}
                            onPress={row.turn === null ? undefined : () => onStep(line.id)}
                        />
                    ))}
                </View>
            ) : null}
        </View>
    );
}

/** One step's line: the web's StepLine, a stored one opening the sheet at it. */
function Line({ line, onPress }: { line: StepLine; onPress: (() => void) | undefined }) {
    const colors = useColors();
    const say = useSay();
    const failed = line.state === 'failed';
    const label = [
        say(line.verb),
        line.detail === undefined ? undefined : say(line.detail),
        failed
            ? say(FAILED)
            : line.state === 'stopped'
              ? say(STOPPED)
              : line.state === 'running'
                ? say(RUNNING)
                : undefined,
        line.duration === undefined ? undefined : say(line.duration),
    ]
        .filter(Boolean)
        .join(', ');
    return (
        <Pressable
            testID={`trace-line-${line.id}`}
            accessibilityRole={onPress === undefined ? 'text' : 'button'}
            accessibilityLabel={label}
            accessibilityHint={onPress === undefined ? undefined : say(SHOWS_DETAIL)}
            disabled={onPress === undefined}
            onPress={onPress}
            android_ripple={ios || onPress === undefined ? undefined : { color: colors.muted }}
            className={
                ios
                    ? 'flex-row items-center gap-2 rounded-md px-1.5 py-1 active:bg-muted'
                    : 'flex-row items-center gap-2 rounded-md px-1.5 py-1'
            }
            // CB-502: a line that only shows sits closer; one that opens the sheet keeps the tap target.
            style={{ minHeight: traceLineMinHeight(Platform.OS, onPress !== undefined) }}
        >
            <AppSymbol name={TRACE_ICONS[line.icon]} size={14} color={failed ? 'destructive' : 'muted-foreground'} />
            <Text variant="footnote" tone="muted" numberOfLines={1} className="min-w-0 flex-1">
                <Text variant="footnote">{say(line.verb)}</Text>
                {line.detail ? (
                    <Text variant="footnote" tone="muted" style={line.code ? { fontFamily: MONO } : undefined}>
                        {` ${say(line.detail)}`}
                    </Text>
                ) : null}
            </Text>
            {failed ? (
                <View className="flex-row items-center gap-1">
                    <AppSymbol name="circle-alert" size={13} color="destructive" />
                    <Text variant="footnote" weight="medium" tone="destructive">
                        {say(FAILED)}
                    </Text>
                </View>
            ) : line.state === 'stopped' ? (
                <Text variant="footnote" tone="muted">
                    {say(STOPPED)}
                </Text>
            ) : line.state === 'running' && line.kind === 'tool' ? (
                <ActivityIndicator
                    size="small"
                    color={colors['muted-foreground']}
                    style={{ transform: [{ scale: 0.6 }] }}
                />
            ) : null}
            {line.duration === undefined ? null : (
                <Text variant="footnote" tone="muted" style={{ fontVariant: ['tabular-nums'] }}>
                    {say(line.duration)}
                </Text>
            )}
            {onPress === undefined ? null : (
                <AppSymbol name="chevron-right" size={12} weight="semibold" color="muted-foreground" />
            )}
        </Pressable>
    );
}

/** A run's note beyond its stream (CB-434): it works in the background, or it reported back. */
export function RunNote({
    row,
    socio,
    onOpen,
}: {
    row: RunNoteRow;
    socio: string | null;
    onOpen: (link: string) => void;
}) {
    const say = useSay();
    const text = say(runNoteText(row, socio));
    const link = row.note === 'report' ? (row.link ?? null) : null;
    return (
        <View
            testID={`chat-${row.id.replace(':', '-')}`}
            className="flex-row items-center gap-2 self-stretch rounded-md border border-dashed border-border px-3 py-2"
        >
            <AppSymbol
                name={row.note === 'background' ? 'hourglass' : 'circle-check'}
                size={14}
                color="muted-foreground"
            />
            <Text variant="footnote" tone="muted" className="min-w-0 flex-1" accessibilityRole="text">
                {text}
            </Text>
            {link === null ? null : <Button label={say(OPEN)} variant="ghost" onPress={() => onOpen(link)} />}
        </View>
    );
}
