import { Pressable } from 'react-native';

import { cx } from './cx';
import { usePillRadius } from './pill';
import { Text } from './text';

/** One of several choices as a pill: the board's filters (any of them), File an issue's (one). */
export function ChoicePill(props: {
    readonly role: 'checkbox' | 'radio';
    readonly label: string;
    readonly on: boolean;
    readonly onPress: () => void;
    readonly testID: string;
    /** How many things it would show, after its label. */
    readonly count?: number | undefined;
    readonly disabled?: boolean;
}) {
    const { label, on, count, disabled } = props;
    // Set at the accessibility text sizes only: there its words wrap inside it, below them nothing changes.
    const radius = usePillRadius('subheadline', 7);
    return (
        <Pressable
            testID={props.testID}
            accessibilityRole={props.role}
            accessibilityState={{ checked: on, ...(disabled === undefined ? {} : { disabled }) }}
            accessibilityLabel={count === undefined ? label : `${label}, ${count}`}
            disabled={disabled}
            onPress={props.onPress}
            className={cx(
                'min-h-11 flex-row items-center gap-2 rounded-full border px-4',
                on ? 'border-primary bg-primary/10' : 'border-border active:bg-accent/50',
                disabled && 'opacity-50',
                radius && 'max-w-full py-1.5',
            )}
            style={radius}
        >
            <Text
                className={radius ? 'shrink' : undefined}
                variant="subheadline"
                weight={on ? 'medium' : 'normal'}
                tone={on ? 'default' : 'muted'}
            >
                {label}
            </Text>
            {count === undefined ? null : (
                <Text variant="footnote" tone="muted">
                    {count}
                </Text>
            )}
        </Pressable>
    );
}
