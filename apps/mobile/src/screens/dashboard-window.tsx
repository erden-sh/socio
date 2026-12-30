import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';

import type { ParamValue } from '@socio/shared/dashboards/resolve';
import { QUERY_SPEC_LIMITS, type RelativeUnit } from '@socio/shared/dataset-query/spec';
import { daysText } from '@socio/shared/locale';

import { useSay } from '../i18n/use-t';
import { dashboards, webDashboards } from '../i18n/words';
import { type CustomWindowRow, WINDOW_UNITS } from '../shell/dashboards';
import { AppSymbol, Field, Text } from '../ui';

import { DateField } from './dataset-date-field';

// A dashboard window the person sets themself (the web's ParamBar), under its entry in the
// settings sheet: two dates, or a count and a unit. The count is a draft while typed: it is sent
// when typing ends or a unit is tapped (with that unit), and only a change in the saved count
// replaces it, not the sheet drawing again with the same value.

/** The count typed, when it's one a window takes (1 to the spec's limit). */
export function draftCount(text: string): number | null {
    const next = Number(text);
    return text.trim() !== '' && Number.isInteger(next) && next >= 1 && next <= QUERY_SPEC_LIMITS.relativeCount
        ? next
        : null;
}

/** Two dates that are always set, From and To, each by its name and as a date is said, and a line when From is after To; `testID-from` and `testID-to`. */
export function FromTo({
    from,
    to,
    testID,
    onChange,
}: {
    from: string;
    to: string;
    testID: string;
    onChange: (from: string, to: string) => void;
}) {
    const say = useSay();
    const fields = (['from', 'to'] as const).map((end) => {
        const day = end === 'from' ? from : to;
        return (
            <DateField
                key={end}
                label={say(dashboards(`window.${end}`))}
                text={daysText(day, day)}
                value={day}
                required
                time={false}
                timeZone="UTC"
                testID={`${testID}-${end}`}
                onChange={(next) => {
                    if (typeof next === 'string') {
                        onChange(end === 'from' ? next : from, end === 'to' ? next : to);
                    }
                }}
            />
        );
    });
    return (
        <>
            {fields}
            {from > to ? (
                <Text
                    variant="footnote"
                    tone="destructive"
                    accessibilityLiveRegion="polite"
                    testID={`${testID}-backwards`}
                >
                    {say(webDashboards('range.backwards'))}
                </Text>
            ) : null}
        </>
    );
}

interface SettingDatesProps {
    from: string;
    to: string;
    testID: string;
    choose: (from: string, to: string) => void;
}

/** A setting's two dates: a choice applies at once, except while From is after To, which stays here and says so. */
export function SettingDates(props: SettingDatesProps) {
    // The dates that apply changed (here, or put back after a failed run): they replace the draft.
    return <DraftDates key={`${props.from} ${props.to}`} {...props} />;
}

function DraftDates({ from, to, testID, choose }: SettingDatesProps) {
    const [draft, setDraft] = useState({ from, to });
    return (
        <FromTo
            from={draft.from}
            to={draft.to}
            testID={testID}
            onChange={(start, end) => {
                setDraft({ from: start, to: end });
                if (start <= end) {
                    choose(start, end);
                }
            }}
        />
    );
}

export function CustomWindow({
    name,
    custom,
    choose,
}: {
    name: string;
    custom: CustomWindowRow;
    choose: (name: string, value: ParamValue) => void;
}) {
    const say = useSay();
    const saved = custom.kind === 'last' ? custom.count : null;
    const [count, setCount] = useState(saved === null ? '' : String(saved));
    // On the saved count's value, not the row's identity: the sheet builds a new row each time it draws.
    useEffect(() => {
        if (saved !== null) {
            setCount(String(saved));
        }
    }, [saved]);
    if (custom.kind === 'dates') {
        const { from, to } = custom;
        return (
            <View className="gap-2 pt-1" testID={`dashboard-param-${name}-dates`}>
                <SettingDates
                    from={from}
                    to={to}
                    testID={`dashboard-param-${name}`}
                    choose={(start, end) => choose(name, { between: [start, end] } as ParamValue)}
                />
            </View>
        );
    }
    /** Sends the draft count (the saved one if the draft isn't a count) with `unit`, if either changed. */
    const send = (unit: RelativeUnit) => {
        const typed = draftCount(count);
        if (typed === null) {
            setCount(String(custom.count));
        }
        const next = typed ?? custom.count;
        if (next !== custom.count || unit !== custom.unit) {
            choose(name, { last_n: { count: next, unit } } as ParamValue);
        }
    };
    return (
        <View className="gap-2 pt-1" testID={`dashboard-param-${name}-last`}>
            <Field
                label={say(webDashboards('window.count'))}
                value={count}
                onChangeText={setCount}
                onEndEditing={() => send(custom.unit)}
                onSubmitEditing={() => send(custom.unit)}
                keyboardType="number-pad"
                returnKeyType="done"
                maxLength={String(QUERY_SPEC_LIMITS.relativeCount).length}
                testID={`dashboard-param-${name}-count`}
            />
            <View accessibilityRole="radiogroup" accessibilityLabel={say(webDashboards('window.unit-label'))}>
                {WINDOW_UNITS.map((option) => (
                    <Pressable
                        key={option.value}
                        testID={`dashboard-param-${name}-unit-${option.value}`}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: option.value === custom.unit }}
                        onPress={() => send(option.value)}
                        className="min-h-11 flex-row items-center gap-3 py-2 active:opacity-70"
                    >
                        <Text className="min-w-0 flex-1">{say(option.label)}</Text>
                        {option.value === custom.unit ? <AppSymbol name="check" color="primary" /> : null}
                    </Pressable>
                ))}
            </View>
        </View>
    );
}
