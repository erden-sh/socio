import { Platform, PlatformColor, View } from 'react-native';

import { Text } from '../ui';
import { cx } from '../ui/cx';

import type { MeterTone } from './capacity-view';

// A usage meter (board C1–C3): a label and a value over a bar. Its color is never the only signal:
// `words` says the percent and whether it is near or at its limit, and screen readers hear it as a
// progress bar with its value.

// The track: iOS's own fill for a bar's empty part (UIProgressView's), which reads on a white cell in
// Light and a dark one in Dark; Socio's muted gray elsewhere. Socio's muted on a white cell was all
// but invisible (L4).
const TRACK = Platform.OS === 'ios' ? { backgroundColor: PlatformColor('systemFill') } : undefined;

const FILL: Readonly<Record<MeterTone, string>> = {
    normal: 'bg-primary',
    near: 'bg-tone-amber',
    full: 'bg-destructive',
    unknown: 'bg-transparent',
};

/** In a meter's place, a window the read didn't report: its label and what it says instead, no bar. */
export function NoMeter({
    label,
    words,
    testID,
}: {
    readonly label: string;
    readonly words: string;
    readonly testID?: string;
}) {
    return (
        <View accessible accessibilityLabel={`${label}: ${words}`} testID={testID} className="min-w-0 flex-1 gap-1">
            <Text variant="meta" numberOfLines={1}>
                {label}
            </Text>
            <Text variant="meta" tone="muted" numberOfLines={2}>
                {words}
            </Text>
        </View>
    );
}

export function Meter({
    label,
    right,
    note = null,
    pct,
    tone,
    words,
    testID,
}: {
    readonly label: string;
    readonly right: string;
    /** The tone in words under the bar ("near its limit"), so color is never the only sign; or null. */
    readonly note?: string | null;
    readonly pct: number | null;
    readonly tone: MeterTone;
    /** What a screen reader says: "Weekly: 87%, near its limit". */
    readonly words: string;
    readonly testID?: string;
}) {
    const shown = pct === null ? 0 : Math.min(100, Math.max(0, Math.round(pct)));
    return (
        <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel={words}
            accessibilityValue={pct === null ? { text: 'unknown' } : { min: 0, max: 100, now: shown }}
            testID={testID}
            className="min-w-0 flex-1 gap-1"
        >
            <View className="flex-row items-baseline justify-between gap-2">
                <Text variant="meta" numberOfLines={1}>
                    {label}
                </Text>
                <Text
                    variant="meta"
                    numberOfLines={1}
                    tone={tone === 'full' ? 'destructive' : 'muted'}
                    className="shrink"
                >
                    {right}
                </Text>
            </View>
            <View className={cx('h-1.5 overflow-hidden rounded-full', TRACK === undefined && 'bg-muted')} style={TRACK}>
                <View className={cx('h-full rounded-full', FILL[tone])} style={{ width: `${shown}%` }} />
            </View>
            {note === null ? null : (
                <Text variant="meta" numberOfLines={1} tone={tone === 'full' ? 'destructive' : 'default'}>
                    {note}
                </Text>
            )}
        </View>
    );
}
