import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';

import { readAt } from '@socio/shared/dashboards/kept';

import { useSay } from '../i18n/use-t';
import { dashboards, webBlocks, webDashboards } from '../i18n/words';
import {
    type ExplainAsked,
    type ExplainLine,
    explainPeople,
    type ExplainSection,
    explainView,
    isDenied,
} from '../shell/dashboard-explain';
import type { ExplainRow } from '../shell/dashboards';
import {
    type DashboardExplained,
    type DashboardReader,
    type DashboardReadState,
    isTooLongAgo,
} from '../sync/dashboard-reader';
import { AppSymbol, Button, Text } from '../ui';
import { cx } from '../ui/cx';
import { useAnnouncement } from '../ui/use-announcement';

import { useRouteSheet } from './route-sheet';

// "How it's worked out": one native sheet over a dashboard, opened from a figure and never by
// scrolling. It asks the server only once it is open, and no longer once it is closed. Every line
// is the view model's (src/shell/dashboard-explain.ts); this file asks and draws.

/** The sheet of the figure tapped last. Returns what opens it. */
export function useExplainSheet(reader: DashboardReader | null, state: DashboardReadState) {
    const say = useSay();
    const [asked, setAsked] = useState<ExplainAsked | null>(null);
    const close = () => setAsked(null);
    // Saved since without that figure, or lost: there is nothing to explain any more.
    const there = asked !== null && reader !== null && explainView(state, asked, null, {}, say) !== null;
    if (asked !== null && !there) {
        setAsked(null);
    }
    useRouteSheet(
        there
            ? {
                  testID: 'dashboard-explain-sheet',
                  title: say(webBlocks('explain.title')),
                  tall: true,
                  actions: (
                      <Button
                          variant="ghost"
                          label={say(dashboards('page.done'))}
                          onPress={close}
                          testID="dashboard-explain-done"
                      />
                  ),
                  body: (
                      <Explained
                          reader={reader}
                          state={state}
                          asked={asked}
                          choose={(metric) => setAsked({ ...asked, metric })}
                      />
                  ),
              }
            : null,
        close,
    );
    return (block: string, metric: string, row?: ExplainRow, comparison?: string) =>
        setAsked({ block, metric, ...(row ? { row } : {}), ...(comparison === undefined ? {} : { comparison }) });
}

function useExplained(reader: DashboardReader, state: DashboardReadState, { block, metric, row }: ExplainAsked) {
    const [tries, setTries] = useState(0);
    const [got, setGot] = useState<{ key: string; answer: DashboardExplained } | null>(null);
    const { run } = state;
    const rowKey = row?.key;
    const column = row?.column;
    const denied = isDenied(state, { block, metric });
    /**
     * What is asked; null while the dashboard has no figures to ask about. An answer from before access
     * changed is no answer. Not the moment the figures were read: once they are read again, what the sheet
     * says of the change would be gone at once.
     */
    const key = run === null ? null : JSON.stringify([block, metric, rowKey, run.version, run.params, denied, tries]);
    const again = () => {
        setTries((n) => n + 1);
        if (run === null) {
            // The dashboard's own figures first: once they are there, the question is asked.
            void reader.refresh();
        }
    };
    useEffect(() => {
        if (key === null) {
            return;
        }
        const ended = new AbortController();
        const one = rowKey === undefined || column === undefined ? undefined : { key: rowKey, column };
        void reader.explain(block, metric, ended.signal, one).then((answer) => {
            if (!ended.signal.aborted) {
                setGot({ key, answer });
            }
        });
        return () => ended.abort();
    }, [reader, block, metric, rowKey, column, key]);
    const answer = got !== null && got.key === key ? got.answer : null;
    // Too old to say, until the dashboard has read it again: then it is asked again.
    if (
        run !== null &&
        answer?.status === 'failed' &&
        isTooLongAgo(answer.error) &&
        answer.at !== undefined &&
        answer.at !== readAt(run, block)
    ) {
        setTries((n) => n + 1);
    }
    return { answer, again, question: `${key} ${tries}` };
}

/** Names by id, asked for again with each `question`: the reader sends only for those it has no answer about. */
function useNames(reader: DashboardReader, ids: readonly string[], question: string) {
    const [names, setNames] = useState<Readonly<Record<string, string>>>({});
    const key = JSON.stringify(ids);
    useEffect(() => {
        let ended = false;
        void reader.names(JSON.parse(key) as string[]).then((known) => {
            if (!ended) {
                setNames((before) => ({ ...before, ...known }));
            }
        });
        return () => {
            ended = true;
        };
    }, [reader, key, question]);
    return names;
}

export function Explained(props: {
    reader: DashboardReader;
    state: DashboardReadState;
    asked: ExplainAsked;
    choose: (metric: string) => void;
}) {
    const say = useSay();
    const { reader, state, asked } = props;
    const { answer, again, question } = useExplained(reader, state, asked);
    const names = useNames(reader, explainPeople(state.dashboard?.dashboard.metrics, asked.metric), question);
    const view = explainView(state, asked, answer, names, say);
    const failed = view !== null && typeof view.state === 'object' ? view.state : null;
    useAnnouncement(failed === null ? undefined : say(failed.failed), { onAppear: true });
    if (view === null) {
        return null;
    }
    return (
        <View className="gap-4 pb-6">
            {view.choices.length === 0 ? null : (
                <View className="flex-row flex-wrap gap-2">
                    {view.choices.map(({ metric, label, chosen }) => (
                        <Pressable
                            key={metric}
                            testID={`dashboard-explain-choice-${metric}`}
                            accessibilityRole="radio"
                            accessibilityState={{ checked: chosen }}
                            onPress={() => props.choose(metric)}
                            className={cx(
                                'min-h-11 justify-center rounded-lg border px-3 py-2 active:opacity-70',
                                chosen ? 'border-primary bg-muted' : 'border-border',
                            )}
                        >
                            <Text variant="subheadline" weight={chosen ? 'semibold' : 'normal'}>
                                {label}
                            </Text>
                        </Pressable>
                    ))}
                </View>
            )}
            <View className="gap-1">
                <Text accessibilityRole="header" variant="headline">
                    {view.basis === null ? view.name : `${view.name} · ${say(view.basis)}`}
                </Text>
                {view.value === null ? null : (
                    <Text variant="title1" weight="bold" testID="dashboard-explain-value">
                        {view.value}
                    </Text>
                )}
                {view.none === null ? null : <Text>{say(view.none)}</Text>}
                {view.under.map((line, i) => (
                    <Text key={i} variant="footnote" tone="muted">
                        {say(line)}
                    </Text>
                ))}
            </View>
            {view.noAccess === null ? null : (
                <View className="flex-row items-start gap-2" testID="dashboard-explain-no-access">
                    <AppSymbol name="lock" size={16} color="muted-foreground" />
                    <Text className="min-w-0 flex-1">{say(view.noAccess)}</Text>
                </View>
            )}
            {view.meaning ? <Text>{view.meaning}</Text> : null}
            {view.state === 'loading' ? (
                <View className="flex-row items-center gap-2" testID="dashboard-explain-loading">
                    <ActivityIndicator size="small" />
                    <Text tone="muted">{say(webDashboards('explain.loading'))}</Text>
                </View>
            ) : null}
            {failed === null ? null : (
                <View className="items-start gap-2" testID="dashboard-explain-failed">
                    <Text tone="muted">{say(failed.failed)}</Text>
                    {failed.again ? (
                        <Button variant="secondary" label={say(webDashboards('page.retry'))} onPress={again} />
                    ) : null}
                </View>
            )}
            {view.sections.map((section, i) => (
                <Section key={i} section={section} />
            ))}
        </View>
    );
}

function Section({ section }: { section: ExplainSection }) {
    const say = useSay();
    const { title, meaning, lines, total, notes, facts } = section;
    return (
        <View className="gap-3">
            {title === null ? null : (
                <Text accessibilityRole="header" variant="subheadline" weight="semibold">
                    {say(title)}
                </Text>
            )}
            {meaning === null ? null : <Text>{meaning}</Text>}
            {lines.length === 0 ? null : (
                <View className="gap-2 rounded-lg bg-muted p-3">
                    {lines.map((line, i) => (
                        <Amount key={i} line={line} />
                    ))}
                    {total === null ? null : (
                        <View className="border-t border-border pt-2">
                            <Amount line={total} formula={total.formula} bold />
                        </View>
                    )}
                </View>
            )}
            {notes.map((note, i) => (
                <Text key={i} variant="footnote" tone="muted">
                    {say(note)}
                </Text>
            ))}
            {facts.map(({ label, lines: said }, i) => (
                <View key={i} className="gap-0.5" accessible>
                    <Text variant="footnote" tone="muted">
                        {say(label)}
                    </Text>
                    {said.map((line, j) => (
                        <Text key={j} variant="subheadline">
                            {say(line)}
                        </Text>
                    ))}
                </View>
            ))}
        </View>
    );
}

/** A line of the arithmetic. The amount goes under its name where both don't fit beside each other. */
function Amount({
    line,
    formula = null,
    bold = false,
}: {
    line: ExplainLine;
    formula?: string | null;
    bold?: boolean;
}) {
    const say = useSay();
    const weight = bold ? 'semibold' : 'normal';
    return (
        <View className="flex-row flex-wrap items-baseline justify-between gap-x-3" accessible>
            <View className="shrink">
                <Text variant="subheadline" weight={weight}>
                    {say(line.label)}
                </Text>
                {formula === null ? null : (
                    <Text variant="footnote" tone="muted">
                        {formula}
                    </Text>
                )}
            </View>
            <Text variant="subheadline" weight={weight} className="ml-auto" style={{ fontVariant: ['tabular-nums'] }}>
                {line.value}
            </Text>
        </View>
    );
}
