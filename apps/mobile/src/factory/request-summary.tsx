import { View } from 'react-native';

import { Text } from '../ui';

import { CommandText } from './phone-ui';
import type { RequestView } from './request-view';

/**
 * A permission request in words (board I3, S2): its title, the command in monospace that wraps, and
 * the rest as `key: value` lines. `commandLines` caps the command on a card; a sheet shows it whole.
 */
export function RequestSummary({
    view,
    commandLines,
    testID,
}: {
    readonly view: RequestView;
    readonly commandLines?: number;
    readonly testID?: string;
}) {
    return (
        <View className="gap-2" {...(testID === undefined ? {} : { testID })}>
            <Text variant="body" weight="semibold" {...(testID === undefined ? {} : { testID: `${testID}-title` })}>
                {view.title}
            </Text>
            {view.command === null ? null : (
                <CommandText
                    command={view.command}
                    {...(commandLines === undefined ? {} : { lines: commandLines })}
                    {...(testID === undefined ? {} : { testID: `${testID}-command` })}
                />
            )}
            {view.lines.map((line) => (
                <Text key={line.key} variant="footnote" tone="muted" selectable>
                    <Text variant="footnote" weight="semibold" tone="muted">
                        {`${line.key}: `}
                    </Text>
                    {line.value}
                </Text>
            ))}
        </View>
    );
}
