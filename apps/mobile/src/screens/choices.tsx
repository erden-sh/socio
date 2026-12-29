import { Pressable, View } from 'react-native';

import { AppSymbol, Text } from '../ui';
import { cx } from '../ui/cx';

/** The indent of a tree's levels, in points. */
const INDENT = 16;

/** One choice of a short list in a sheet, checked: Move's Space and place, a dashboard's Space. */
export function Choices(props: {
    title: string;
    choices: readonly { id: string; label: string; depth: number }[];
    chosen: string;
    onChoose: (id: string) => void;
    testID: string;
}) {
    return (
        <View className="gap-1" accessibilityRole="radiogroup" accessibilityLabel={props.title}>
            <Text variant="footnote" tone="muted" weight="medium">
                {props.title}
            </Text>
            <View className="overflow-hidden rounded-xl border border-border">
                {props.choices.map((choice, index) => {
                    const on = choice.id === props.chosen;
                    return (
                        <Pressable
                            key={choice.id}
                            testID={`${props.testID}-${choice.id === '' ? 'top' : choice.id}`}
                            accessibilityRole="radio"
                            accessibilityState={{ checked: on }}
                            onPress={() => props.onChoose(choice.id)}
                            className={cx(
                                'min-h-12 flex-row items-center gap-3 p-3 active:bg-accent',
                                index > 0 && 'border-t border-border',
                                on && 'bg-accent',
                            )}
                            style={{ paddingLeft: 12 + choice.depth * INDENT }}
                        >
                            <Text numberOfLines={1} className="min-w-0 flex-1">
                                {choice.label}
                            </Text>
                            {on ? <AppSymbol name="check" color="primary" /> : null}
                        </Pressable>
                    );
                })}
            </View>
        </View>
    );
}
