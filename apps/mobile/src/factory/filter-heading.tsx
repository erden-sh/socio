import { View } from 'react-native';

import { Text } from '../ui';

import { TapChip } from './phone-ui';
import { filterHeading, SHOW_EVERYTHING, SHOW_EVERYTHING_HINT, type TabFilter } from './tab-bar-view';

// The heading a Factory tab's list shows while its bar's filter is on (socio-222).

/**
 * The list's heading while a tab's filter is on: the choice and how many it shows ("Waiting on you · 3"), and one tap
 * back to Everything. Nothing while the filter is off.
 */
export function FilterHeading<T extends string>({
    filter,
    shown,
    testID,
}: {
    readonly filter: TabFilter<T>;
    readonly shown: number;
    readonly testID: string;
}) {
    const heading = filterHeading(filter, shown);
    const everything = filter.choices[0];
    if (heading === null || everything === undefined) {
        return null;
    }
    return (
        <View className="flex-row items-center gap-3" testID={testID}>
            <Text variant="title3" weight="bold" accessibilityRole="header" className="min-w-0 flex-1">
                {heading}
            </Text>
            <TapChip
                icon="x"
                label={SHOW_EVERYTHING}
                hint={SHOW_EVERYTHING_HINT}
                onPress={() => filter.onChange(everything.value)}
                testID={`${testID}-clear`}
            />
        </View>
    );
}
