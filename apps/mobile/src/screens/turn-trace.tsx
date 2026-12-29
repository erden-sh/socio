import type { StaticScreenProps } from '@react-navigation/native';
import * as Clipboard from 'expo-clipboard';
import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react';
import { Platform, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { chatSource } from '../chat/chat-source';
import { loadRunTrace } from '../chat/run-trace';
import { prettyResult, resultEntries, RESULT, type ValueEntry } from '../chat/trace-values';
import {
    chatTurns,
    INPUT,
    type RunDetail,
    type RunSection,
    type StepView,
    traceSheet,
    troubleLines,
} from '../chat/turn-trace';
import { useSay } from '../i18n/use-t';
import { chat as line, type Line, type Words } from '../i18n/words';
import { useHasWorkspaceScope, useWorkspaceScope } from '../live';
import { useAdvanced } from '../platform/device-settings';
import type { ChatHistory } from '../sync/history';
import { Button, AppSymbol, Text } from '../ui';

import { CardPicture } from './attachments';
import { ReplyMarkdown } from './chat-markdown';
import { TRACE_ICONS } from './trace-icons';

// A turn's trace: the sheet a transcript's
// trace line opens (CB-434: at its step, `step`, opened), over the chat, which keeps its history in memory. Its steps
// in the web's words, reasoning opening to its text, a failure saying what
// failed, a tool's picture (a screenshot) opening to it (CB-416, the web's
// ToolImageThumb). With Advanced mode on, each tool step opens to its time, raw codes,
// call id, inputs and result (a preview's whole result fetched as it opens),
// and the run's model, tokens, rounds and timings come from its trace.

/** Characters a code block shows before "Show all". */
const CODE_CHARS = 2_400;
const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });

// The sheet's words are keys of `app.chat` (words.ts); a tool's verb, its fields' names and
// values, ids and the server's codes are data, as the trace has them.
const FAILED = line('trace.failed');
const STOPPED = line('trace.stopped');
const TRY_AGAIN = line('trace.try-again');
/** The copy buttons' words, by what they copy. */
const COPY_LABELS: Readonly<Record<string, Words>> = {
    run: line('trace.copy.run'),
    turn: line('trace.copy.turn'),
    call: line('trace.copy.call'),
    input: line('trace.copy.input'),
    result: line('trace.copy.result'),
};

export function TurnTraceScreen({ route }: StaticScreenProps<{ chat: string; turn: string; step?: string }>) {
    return useHasWorkspaceScope() ? (
        <TurnTrace chat={route.params.chat} turn={route.params.turn} step={route.params.step} />
    ) : null;
}

function TurnTrace({ chat, turn: turnId, step: opened }: { chat: string; turn: string; step: string | undefined }) {
    const scope = useWorkspaceScope();
    const insets = useSafeAreaInsets();
    const advanced = useAdvanced();
    const [source] = useState(() => chatSource(scope.histories.history(chat), scope.follows.follow(chat)));
    useEffect(() => source.history.use(), [source]);
    const snapshot = useSyncExternalStore(source.subscribe, source.get);
    const turn = chatTurns(snapshot.runs).find((found) => found.id === turnId);
    const [details, retry] = useRunDetails(turn?.runIds ?? [], advanced);
    const say = useSay();
    if (turn === undefined) {
        return (
            <View testID="turn-trace" className="bg-sheet p-5">
                <Text variant="subheadline" tone="muted">
                    {say(line('trace.gone'))}
                </Text>
            </View>
        );
    }
    const sheet = traceSheet(turn, advanced, details);
    return (
        <ScrollView
            testID="turn-trace"
            className="bg-sheet"
            contentContainerStyle={{ padding: 20, paddingBottom: 20 + insets.bottom, gap: 16 }}
        >
            <View className="flex-row items-center gap-2">
                <AppSymbol name={TRACE_ICONS[sheet.summary.icon]} color="muted-foreground" />
                <Text accessibilityRole="header" variant="headline" className="flex-1">
                    {say(sheet.summary.label)}
                </Text>
                {troubleLines(sheet.summary).map(({ words, tone }) => (
                    <Text key={words.key} tone={tone}>
                        {say(words)}
                    </Text>
                ))}
            </View>
            <View className="gap-1">
                {sheet.steps.map((step) => (
                    <Step key={step.id} step={step} history={source.history} opened={step.id === opened} />
                ))}
            </View>
            {sheet.advanced ? (
                <View testID="turn-trace-advanced" className="gap-3">
                    <DetailLine name={line('trace.advanced.turn')} value={sheet.advanced.turnId} copy="turn" />
                    {sheet.advanced.runs.map((run) => (
                        <Run key={run.runId} run={run} onRetry={retry} />
                    ))}
                </View>
            ) : null}
        </ScrollView>
    );
}

/** Each run's trace while Advanced mode is on, by `runIds`' order, with Try again for those that failed. */
function useRunDetails(runIds: readonly string[], advanced: boolean): [RunDetail[], () => void] {
    const scope = useWorkspaceScope();
    const key = runIds.join('\n');
    const [found, setFound] = useState<Readonly<Record<string, RunDetail>>>({});
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        if (!advanced || key === '') {
            return;
        }
        const controller = new AbortController();
        for (const runId of key.split('\n')) {
            setFound((known) =>
                known[runId]?.state === 'loaded' ? known : { ...known, [runId]: { state: 'loading' } },
            );
            loadRunTrace(scope.fetch, runId, controller.signal).then(
                (view) => setFound((known) => ({ ...known, [runId]: { state: 'loaded', view } })),
                (error: unknown) => {
                    if (!controller.signal.aborted) {
                        console.warn('[trace] run trace not loaded', error);
                        setFound((known) => ({ ...known, [runId]: { state: 'failed' } }));
                    }
                },
            );
        }
        return () => controller.abort();
    }, [scope, key, advanced, attempt]);
    return [runIds.map((runId) => found[runId] ?? { state: 'loading' }), () => setAttempt((value) => value + 1)];
}

function Step({ step, history, opened }: { step: StepView; history: ChatHistory; opened: boolean }) {
    const opens = step.kind === 'reasoning' || step.advanced !== undefined || step.image !== undefined;
    // The transcript's line the sheet came from opens as the sheet does (CB-434).
    const [open, setOpen] = useState(opened && opens);
    const failed = step.state === 'failed';
    const say = useSay();
    const label = [
        say(step.verb),
        step.detail === undefined ? undefined : say(step.detail),
        failed ? say(FAILED) : step.state === 'stopped' ? say(STOPPED) : undefined,
    ]
        .filter(Boolean)
        .join(', ');
    return (
        <View testID={`trace-step-${step.id}`}>
            <Pressable
                accessibilityRole={opens ? 'button' : undefined}
                accessibilityLabel={label}
                accessibilityState={opens ? { expanded: open } : undefined}
                disabled={!opens}
                onPress={() => setOpen(!open)}
                className="min-h-11 flex-row items-center gap-2 rounded-md px-2 py-2 active:bg-muted"
            >
                <AppSymbol name={TRACE_ICONS[step.icon]} color={failed ? 'destructive' : 'muted-foreground'} />
                <Text className="flex-1" numberOfLines={open ? undefined : 2}>
                    {say(step.verb)}
                    {step.detail ? (
                        <Text variant="subheadline" tone="muted" style={step.code ? { fontFamily: MONO } : undefined}>
                            {` ${say(step.detail)}`}
                        </Text>
                    ) : null}
                </Text>
                {failed ? (
                    <Text variant="footnote" weight="medium" tone="destructive">
                        {say(FAILED)}
                    </Text>
                ) : step.state === 'stopped' ? (
                    <Text variant="footnote" tone="muted">
                        {say(STOPPED)}
                    </Text>
                ) : null}
                {step.advanced?.duration ? (
                    <Text variant="footnote" tone="muted">
                        {say(step.advanced.duration)}
                    </Text>
                ) : null}
                {opens ? <AppSymbol name="chevron-right" size={14} color="muted-foreground" /> : null}
            </Pressable>
            {step.message !== undefined ? (
                <View
                    className={
                        failed
                            ? 'ml-8 flex-row items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-2'
                            : 'ml-8 flex-row items-start gap-2 rounded-md border border-border bg-muted p-2'
                    }
                >
                    <AppSymbol name="circle-alert" size={14} color={failed ? 'destructive' : 'muted-foreground'} />
                    <Text variant="footnote" tone={failed ? 'destructive' : 'muted'} className="flex-1">
                        {say(step.message)}
                    </Text>
                </View>
            ) : null}
            {open && step.text !== undefined ? (
                <View className="ml-8 border-l-2 border-border pl-3">
                    <ReplyMarkdown text={step.text} testID={`trace-reasoning-${step.id}`} />
                </View>
            ) : null}
            {open && step.image !== undefined ? (
                // The web's ToolImageThumb (CB-157): the picture through the image cache, opening the viewer.
                <View className="ml-8 py-1">
                    <CardPicture
                        image={{ id: step.image.id, name: say(step.image.name) }}
                        testID={`trace-image-${step.id}`}
                    />
                </View>
            ) : null}
            {open && step.advanced ? <ToolDetails step={step} history={history} /> : null}
        </View>
    );
}

function ToolDetails({ step, history }: { step: StepView; history: ChatHistory }) {
    const advanced = step.advanced!;
    const full = useFullResult(history, advanced.callId, advanced.resultId, advanced.lightSize !== undefined);
    const result = full.text ?? step.result;
    const say = useSay();
    return (
        <View testID={`trace-details-${step.id}`} className="ml-8 gap-3 py-2">
            <DetailLine name={line('trace.advanced.tool')} value={advanced.tool} />
            <DetailLine name={line('trace.advanced.call')} value={advanced.callId} copy="call" />
            {advanced.codes.length > 0 ? (
                <DetailLine name={line('trace.advanced.codes')} value={advanced.codes.join(' · ')} />
            ) : null}
            {advanced.input ? (
                <Section label={INPUT} copyLabel={COPY_LABELS.input!} copy={advanced.input.raw}>
                    <Entries entries={advanced.input.entries} />
                </Section>
            ) : null}
            {step.state === 'running' ? (
                <Text variant="subheadline" tone="muted">
                    {say(line('trace.waiting-result'))}
                </Text>
            ) : null}
            {result === undefined ? null : (
                <Section label={RESULT} copyLabel={COPY_LABELS.result!} copy={prettyResult(result)}>
                    {full.loading ? (
                        <Text variant="footnote" tone="muted">
                            {say(
                                line('trace.loading-result', {
                                    kb: Math.max(1, Math.round((advanced.lightSize ?? 0) / 1024)),
                                }),
                            )}
                        </Text>
                    ) : null}
                    {full.failed ? (
                        <View className="gap-1">
                            <Text variant="footnote" tone="muted">
                                {say(line('trace.partial-result'))}
                            </Text>
                            <Button label={say(TRY_AGAIN)} variant="ghost" onPress={full.retry} />
                        </View>
                    ) : null}
                    <Entries entries={resultEntries(result)} />
                </Section>
            )}
        </View>
    );
}

/** A preview's whole result, fetched once the step opens (the history keeps it). */
function useFullResult(history: ChatHistory, callId: string, resultId: string | undefined, light: boolean) {
    const [text, setText] = useState<string>();
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        if (!light) {
            return;
        }
        let active = true;
        setFailed(false);
        history.fullResult(callId, resultId).then(
            (content) => {
                if (active) {
                    setText(content);
                }
            },
            (error: unknown) => {
                if (active) {
                    console.warn('[trace] whole result not loaded', error);
                    setFailed(true);
                }
            },
        );
        return () => {
            active = false;
        };
    }, [history, callId, resultId, light, attempt]);
    const cut = light && text === undefined;
    return { text, loading: cut && !failed, failed: cut && failed, retry: () => setAttempt((value) => value + 1) };
}

function Run({ run, onRetry }: { run: RunSection; onRetry: () => void }) {
    const say = useSay();
    return (
        <View testID={`trace-run-${run.runId}`} className="gap-2 rounded-xl border border-border bg-card p-3">
            {run.rows.map((row) => (
                <DetailLine
                    key={row.name.key}
                    name={row.name}
                    value={row.value}
                    copy={row.copy === true ? 'run' : undefined}
                />
            ))}
            {run.state === 'loading' ? (
                <Text variant="subheadline" tone="muted">
                    {say(line('trace.run.loading'))}
                </Text>
            ) : null}
            {run.state === 'missing' ? (
                <Text variant="subheadline" tone="muted">
                    {say(line('trace.run.missing'))}
                </Text>
            ) : null}
            {run.state === 'failed' ? (
                <View className="gap-1">
                    <Text variant="subheadline" tone="muted">
                        {say(line('trace.run.failed'))}
                    </Text>
                    <Button label={say(TRY_AGAIN)} variant="ghost" onPress={onRetry} />
                </View>
            ) : null}
            {run.rounds.map((round, index) => (
                <Text key={index} variant="footnote" tone="muted" style={{ fontFamily: MONO }}>
                    {round.map(say).join(' · ')}
                </Text>
            ))}
        </View>
    );
}

function copyText(text: string) {
    Clipboard.setStringAsync(text).catch((error: unknown) => console.warn('[trace] not copied', error));
}

/** A label and its value; `copy` names what its copy button copies (an id). */
function DetailLine({ name, value, copy }: { name: Line; value: Line; copy?: 'run' | 'turn' | 'call' | undefined }) {
    const say = useSay();
    const text = say(value);
    return (
        <View className="min-h-6 flex-row items-center gap-3">
            <Text variant="footnote" tone="muted" className="w-28">
                {say(name)}
            </Text>
            <Text variant="footnote" selectable className="flex-1" style={copy ? { fontFamily: MONO } : undefined}>
                {text}
            </Text>
            {copy ? (
                <Button
                    label={say(COPY_LABELS[copy]!)}
                    icon="copy"
                    iconOnly
                    variant="ghost"
                    onPress={() => copyText(text)}
                />
            ) : null}
        </View>
    );
}

function Section({
    label,
    copyLabel,
    copy,
    children,
}: {
    label: Words;
    copyLabel: Words;
    copy: string;
    children: ReactNode;
}) {
    const say = useSay();
    return (
        <View className="gap-2">
            <View className="flex-row items-center justify-between">
                <Text variant="footnote" weight="semibold">
                    {say(label)}
                </Text>
                <Button label={say(copyLabel)} icon="copy" iconOnly variant="ghost" onPress={() => copyText(copy)} />
            </View>
            {children}
        </View>
    );
}

function Entries({ entries }: { entries: readonly ValueEntry[] }) {
    return (
        <View className="gap-2">
            {entries.map((entry, index) => (
                <Entry key={index} entry={entry} />
            ))}
        </View>
    );
}

function Entry({ entry }: { entry: ValueEntry }) {
    const say = useSay();
    if (entry.kind === 'row') {
        return <DetailLine name={entry.name} value={entry.value} />;
    }
    if (entry.kind === 'text') {
        return (
            <Text variant="footnote" selectable>
                {entry.text}
            </Text>
        );
    }
    if (entry.kind === 'code') {
        return <CodeBlock label={say(entry.label)} text={entry.text} error={entry.tone === 'error'} />;
    }
    return (
        <View className="gap-1">
            <Text variant="footnote" tone="muted">
                {say(entry.label)} · {say(line('trace.number', { value: entry.items.length + entry.more }))}
            </Text>
            {entry.items.map((item, index) => (
                <Text key={index} variant="footnote">
                    {say(item.title)}
                    {item.meta ? <Text variant="subheadline" tone="muted">{` · ${item.meta}`}</Text> : null}
                    {item.excerpt ? <Text variant="subheadline" tone="muted">{`\n${item.excerpt}`}</Text> : null}
                </Text>
            ))}
            {entry.more > 0 ? (
                <Text variant="footnote" tone="muted">
                    {say(line('trace.values.more', { count: entry.more }))}
                </Text>
            ) : null}
        </View>
    );
}

function CodeBlock({ label, text, error }: { label: string; text: string; error: boolean }) {
    const say = useSay();
    const [all, setAll] = useState(false);
    const cut = !all && text.length > CODE_CHARS;
    return (
        <View className="overflow-hidden rounded-md border border-border bg-muted">
            <Text variant="footnote" tone={error ? 'destructive' : 'muted'} className="border-b border-border p-2">
                {label}
            </Text>
            <Text variant="footnote" selectable className="p-3" style={{ fontFamily: MONO }}>
                {cut ? `${text.slice(0, CODE_CHARS)}…` : text}
            </Text>
            {cut ? (
                <Button
                    label={say(line('trace.values.show-all', { count: text.length }))}
                    variant="ghost"
                    onPress={() => setAll(true)}
                />
            ) : null}
        </View>
    );
}
