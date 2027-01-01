import { View } from 'react-native';

import { Text } from '../ui';

import {
    ANSWER_ON_COMPUTER,
    answerElsewhereLine,
    askKindWord,
    type SessionWaitSource,
    waitAsk,
} from './session-wait-view';

/**
 * A session waiting on Claude Code's own prompt on the computer (socio-231): what it asks, that this phone can't
 * answer it, and where to answer it, in the amber of the session's ask card (board S2), with no controls. Nothing
 * when the session doesn't wait on such a prompt.
 */
export function AnswerElsewhere({ session, testID }: { readonly session: SessionWaitSource; readonly testID: string }) {
    const ask = waitAsk(session);
    if (ask === null || ask.where !== 'computer') {
        return null;
    }
    return (
        <View
            className="gap-2 rounded-3xl border border-tone-amber/25 bg-tone-amber-tint p-4"
            testID={testID}
            accessible
            accessibilityLabel={`${ANSWER_ON_COMPUTER}. ${askKindWord(ask)}: ${ask.text}. ${answerElsewhereLine(session)}`}
        >
            <Text weight="semibold">{ANSWER_ON_COMPUTER}</Text>
            <Text variant="meta" weight="semibold">
                {askKindWord(ask)}
            </Text>
            <Text>{ask.text}</Text>
            <Text tone="muted">{answerElsewhereLine(session)}</Text>
        </View>
    );
}
