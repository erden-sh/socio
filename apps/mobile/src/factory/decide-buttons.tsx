import { useState } from 'react';
import { View } from 'react-native';

import { FactoryButton, FactoryField } from './phone-ui';
import { confirmLabel, REASON_HINT, REASON_LABEL } from './waiting-view';

// Deny and Approve for a pending approval, with the reason the broker keeps beside every decision
// (BROKER.md: "each with its reason on record"; it refuses a decision without one). A tap on either
// asks why in one line, then the same button confirms it; Back drops the reason. A refused decision
// keeps the reason typed, so trying again needs no retyping.

export function DecideButtons({
    busy,
    canApprove,
    onDecide,
    start = null,
    testID,
}: {
    readonly busy: boolean;
    /**
     * Opened from a card's Approve (board I1): straight at Approve's reason, the request shown above it.
     * Back still returns to Deny and Approve; nothing is decided until the reason is typed and confirmed.
     */
    readonly start?: 'allow' | null;
    /** Approve stays off until the whole request has been read. */
    readonly canApprove: boolean;
    readonly onDecide: (decision: 'allow' | 'deny', reason: string) => void;
    readonly testID?: string;
}) {
    const [decision, setDecision] = useState<'allow' | 'deny' | null>(start);
    const [reason, setReason] = useState('');
    // Back cancels the decision, so its reason goes too: it never carries over to the other button.
    const back = () => {
        setDecision(null);
        setReason('');
    };
    if (decision === null) {
        return (
            <View className="flex-row gap-3" testID={testID}>
                <View className="flex-1">
                    <FactoryButton
                        label="Deny"
                        variant="secondary"
                        disabled={busy}
                        onPress={() => setDecision('deny')}
                        testID={testID === undefined ? undefined : `${testID}-deny`}
                    />
                </View>
                <View className="flex-1">
                    <FactoryButton
                        label="Approve"
                        icon="circle-check"
                        disabled={busy || !canApprove}
                        onPress={() => setDecision('allow')}
                        testID={testID === undefined ? undefined : `${testID}-approve`}
                    />
                </View>
            </View>
        );
    }
    return (
        <View className="gap-2" testID={testID}>
            <FactoryField
                label={REASON_LABEL}
                hint={REASON_HINT}
                value={reason}
                onChangeText={setReason}
                editable={!busy}
                autoFocus
                returnKeyType="done"
                testID={testID === undefined ? undefined : `${testID}-reason`}
            />
            <View className="flex-row gap-3">
                <View className="flex-1">
                    <FactoryButton label="Back" variant="secondary" disabled={busy} onPress={back} />
                </View>
                <View className="flex-1">
                    <FactoryButton
                        label={confirmLabel(decision)}
                        variant={decision === 'deny' ? 'destructive' : 'primary'}
                        busy={busy}
                        disabled={reason.trim() === '' || (decision === 'allow' && !canApprove)}
                        onPress={() => onDecide(decision, reason.trim())}
                        testID={testID === undefined ? undefined : `${testID}-confirm`}
                    />
                </View>
            </View>
        </View>
    );
}
