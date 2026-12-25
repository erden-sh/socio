import { useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';

import type { FactorySession } from '../net/factory/sessions';
import { Text } from '../ui';

import { FactoryButton } from './phone-ui';
import { SEND_AGAIN, SEND_AGAIN_HINT, dismissUndelivered, replyMemory, undeliveredRows } from './reply-memory';

// The phone's replies of the last hour that ended not delivered (socio-plugins#283), at the end of the
// session's transcript where the reply was typed: when, why, the words this phone sent, and Send again,
// which puts them back in the box (nothing is sent until Send). The broker lists time and state only;
// the words come from this phone's own memory of what it sent (reply-memory.ts).

export const NO_PREVIEW = 'Sent from another phone or before the app restarted, so its words are not here.';
export const PICTURES_ONLY = 'Pictures only, no words.';

export function UndeliveredReplies({
    session,
    brokerNow,
    onSendAgain,
}: {
    readonly session: Pick<FactorySession, 'id' | 'undelivered'>;
    readonly brokerNow: number;
    readonly onSendAgain: (text: string) => void;
}) {
    const version = useSyncExternalStore(replyMemory.subscribe, replyMemory.version);
    // This phone's clock beside the broker's, taken when each list answer arrives, to line the two up.
    const [clock, setClock] = useState(() => ({ brokerNow, localNow: Date.now() }));
    if (clock.brokerNow !== brokerNow) {
        setClock({ brokerNow, localNow: Date.now() });
    }
    const rows = undeliveredRows(session.id, session.undelivered, clock.brokerNow, clock.localNow, version);
    if (rows.length === 0) {
        return null;
    }
    return (
        <View className="gap-3" testID="live-session-undelivered">
            {rows.map((row, index) => (
                <View
                    key={row.key}
                    className="gap-2 rounded-3xl border border-tone-rose/25 bg-tone-rose-tint p-4"
                    testID={`live-session-undelivered-${index}`}
                >
                    <Text weight="semibold">{row.title}</Text>
                    <Text variant="footnote">{row.reason}</Text>
                    {row.text === null ? (
                        <Text variant="footnote" tone="muted">
                            {NO_PREVIEW}
                        </Text>
                    ) : (
                        <Text numberOfLines={3} tone={row.text === '' ? 'muted' : undefined}>
                            {row.text === '' ? PICTURES_ONLY : row.text}
                        </Text>
                    )}
                    {row.pictures === null ? null : (
                        <Text variant="footnote" tone="muted">
                            {row.pictures}
                        </Text>
                    )}
                    {row.text === null || row.text === '' ? null : (
                        <View className="flex-row">
                            <FactoryButton
                                label={SEND_AGAIN}
                                variant="secondary"
                                accessibilityHint={SEND_AGAIN_HINT}
                                onPress={() => {
                                    onSendAgain(row.text ?? '');
                                    dismissUndelivered(row.key);
                                }}
                                testID={`live-session-undelivered-${index}-again`}
                            />
                        </View>
                    )}
                </View>
            ))}
        </View>
    );
}
