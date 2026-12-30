import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { daysText } from '@socio/shared/dashboards/range-lines';
import type { QueryWindow } from '@socio/shared/dataset-query/spec';

import { useSay } from '../i18n/use-t';
import { webDashboards } from '../i18n/words';
import type { RangeView } from '../shell/dashboards';
import { AppSymbol, Button, Text } from '../ui';

import { DateField } from './dataset-date-field';

// A dashboard's date range, one for every block that follows it (the web's
// DateRange): a button over the settings with the range and its days, and the
// sheet it opens. The common ranges apply at once; two dates of the person's
// own only with Apply, so half a choice never runs.

export function RangeButton({ range, onPress }: { range: RangeView; onPress: () => void }) {
    const say = useSay();
    const name = say(range.value);
    return (
        <View className="gap-1">
            <Pressable
                testID="dashboard-range"
                accessibilityRole="button"
                accessibilityLabel={[`${range.label}: ${name}`, ...(range.days === null ? [] : [range.days])].join(
                    ', ',
                )}
                onPress={onPress}
                className="min-h-11 flex-row items-center gap-2 self-start rounded-lg border border-border bg-card px-3 py-2 active:opacity-70"
            >
                <AppSymbol name="calendar" size={16} color="muted-foreground" />
                <View className="shrink flex-row flex-wrap items-center gap-x-2">
                    <Text variant="subheadline" weight="medium">
                        {name}
                    </Text>
                    {range.days === null ? null : (
                        <Text variant="footnote" tone="muted">
                            {range.days}
                        </Text>
                    )}
                </View>
                <AppSymbol name="chevron-down" size={14} color="muted-foreground" />
            </Pressable>
            {range.still === null ? null : (
                <Text variant="footnote" tone="muted" accessibilityLiveRegion="polite" testID="dashboard-range-still">
                    {say(range.still)}
                </Text>
            )}
        </View>
    );
}

export function RangeSheet({ range, choose }: { range: RangeView; choose: (window: QueryWindow) => void }) {
    const say = useSay();
    return (
        <View className="gap-4 pb-6" testID="dashboard-range-sheet">
            <View accessibilityRole="radiogroup" accessibilityLabel={range.label}>
                {range.groups.map((group, i) => (
                    <View key={group[0]!.key} className={i === 0 ? '' : 'border-t border-border'}>
                        {group.map((option) => (
                            <Pressable
                                key={option.key}
                                testID={`dashboard-range-${option.key}`}
                                accessibilityRole="radio"
                                accessibilityState={{ checked: option.checked }}
                                onPress={() => choose(option.window)}
                                className="min-h-11 flex-row items-center gap-3 py-2 active:opacity-70"
                            >
                                <Text className="min-w-0 flex-1">{say(option.label)}</Text>
                                {option.checked ? <AppSymbol name="check" color="primary" /> : null}
                            </Pressable>
                        ))}
                    </View>
                ))}
            </View>
            {range.from === null || range.to === null ? null : (
                <OwnDates key={`${range.from} ${range.to}`} start={[range.from, range.to]} choose={choose} />
            )}
        </View>
    );
}

/** Two dates of the person's own, from the ones in use. */
function OwnDates({
    start,
    choose,
}: {
    start: readonly [from: string, to: string];
    choose: (window: QueryWindow) => void;
}) {
    const say = useSay();
    const [dates, setDates] = useState(start);
    const [from, to] = dates;
    const backwards = from > to;
    return (
        <View className="gap-2">
            <Text accessibilityRole="header" variant="footnote" weight="semibold" tone="muted">
                {say(webDashboards('range.own'))}
            </Text>
            {([0, 1] as const).map((i) => (
                <DateField
                    key={i}
                    label={say(webDashboards(i === 0 ? 'window.from' : 'window.to'))}
                    text={daysText(dates[i], dates[i])}
                    value={dates[i]}
                    required
                    time={false}
                    timeZone="UTC"
                    testID={`dashboard-range-${i === 0 ? 'from' : 'to'}`}
                    onChange={(day) => {
                        if (typeof day === 'string') {
                            setDates(i === 0 ? [day, to] : [from, day]);
                        }
                    }}
                />
            ))}
            {backwards ? (
                <Text
                    variant="footnote"
                    tone="destructive"
                    accessibilityLiveRegion="polite"
                    testID="dashboard-range-backwards"
                >
                    {say(webDashboards('range.backwards'))}
                </Text>
            ) : null}
            <Button
                label={say(webDashboards('range.apply'))}
                disabled={backwards}
                onPress={() => choose({ between: [from, to] })}
                testID="dashboard-range-apply"
            />
        </View>
    );
}
