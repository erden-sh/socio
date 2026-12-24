import { useState } from 'react';
import { View } from 'react-native';

import { answerQuestion, type BrokerConnection, type QuestionChoice, type WaitingList } from '../net/factory/waiting';
import { Banner, Text } from '../ui';

import { FactoryButton, FactoryField } from './phone-ui';
import { ENDED_NOT_ANSWERED } from './sessions-view';
import { ago } from './waiting-view';

/** A question's own-answer line when it offers choices (board I2). */
export const CHOICE_PLACEHOLDER = 'Or write an answer…';

/** "Asked 14 h ago", from the waiting list's item for this question, or null when it doesn't hold it. */
export function askedLine(list: WaitingList | null, task: string, question: string): string | null {
    const item = list?.items.find(
        (candidate) => candidate.type === 'question' && candidate.task === task && candidate.question === question,
    );
    return item === undefined || list === null ? null : `Asked ${ago(item.at, list.now)}`;
}

/** A question in the chat: a reply box while its task runs; once the task has ended, only what it asked. */
export function QuestionPanel({
    connection,
    task,
    id,
    text,
    choices = [],
    asked,
    ended,
    done,
}: {
    readonly connection: BrokerConnection;
    readonly task: string;
    readonly id: string;
    readonly text: string;
    /** The answers the task offers, each a button that answers with its text (factory-136). */
    readonly choices?: readonly QuestionChoice[];
    readonly asked: string | null;
    /** Its task has ended: shown, never answered. */
    readonly ended: boolean;
    readonly done: () => Promise<void>;
}) {
    const [reply, setReply] = useState('');
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const send = async (answer: string) => {
        setBusy(true);
        setProblem(null);
        const failure = await answerQuestion(connection, { task, question: id }, answer).then(
            () => null,
            (error: unknown) => (error instanceof Error ? error.message : 'That did not go through.'),
        );
        if (failure === null) {
            setReply('');
        } else {
            setProblem(failure);
        }
        setBusy(false);
        await done();
    };
    return (
        <View className="gap-2 rounded-2xl border border-border bg-card p-4" testID={`question-${id}`}>
            <View className="flex-row items-baseline justify-between gap-2">
                <Text variant="row-title">Question</Text>
                {asked === null ? null : (
                    <Text variant="meta" testID={`question-${id}-asked`}>
                        {asked}
                    </Text>
                )}
            </View>
            <Text tone={ended ? 'muted' : 'default'}>{text}</Text>
            {ended ? (
                <Text variant="meta" testID={`question-${id}-ended`}>
                    {ENDED_NOT_ANSWERED}
                </Text>
            ) : (
                <>
                    {choices.map((choice, index) => (
                        <FactoryButton
                            key={choice.label}
                            label={choice.label}
                            variant="secondary"
                            disabled={busy}
                            accessibilityHint={`Answers: ${choice.text}`}
                            onPress={() => void send(choice.text)}
                            testID={`question-${id}-choice-${index}`}
                        />
                    ))}
                    <FactoryField
                        label="Your reply"
                        placeholder={choices.length === 0 ? undefined : CHOICE_PLACEHOLDER}
                        value={reply}
                        onChangeText={setReply}
                        multiline
                        editable={!busy}
                    />
                    {problem === null ? null : <Banner tone="error">{problem}</Banner>}
                    <FactoryButton
                        label="Send reply"
                        busy={busy}
                        disabled={reply.trim() === ''}
                        onPress={() => void send(reply.trim())}
                    />
                </>
            )}
        </View>
    );
}
