import type { ReactNode } from 'react';
import { View } from 'react-native';
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { keyboardFooterInset } from './keyboard-scroll';

/**
 * A footer pinned under a screen that a KeyboardAvoidingView lifts (an issue's comment box): it
 * keeps the bottom safe area while the keyboard is down and gives it up as the keyboard comes
 * (`keyboardFooterInset`), since the lift is already the keyboard's whole height. In a tab on
 * Android that safe area counts the tab bar (navigation/tab-bar-inset.ts), which the keyboard
 * covers: kept, it left the bar's height and the window's inset as a blank band between the
 * composer and the keyboard (294 px at 420 dpi). What it holds pads no safe area of its own.
 */
export function KeyboardFooter({ children, testID }: { children: ReactNode; testID?: string }) {
    const insets = useSafeAreaInsets();
    const { progress } = useReanimatedKeyboardAnimation();
    const inset = useAnimatedStyle(() => ({ height: keyboardFooterInset(insets.bottom, progress.value) }));
    // The inset is a view of its own (`<testID>-inset`), so a Maestro flow sees it with the keyboard
    // down and finds none with it up (issue-keyboard.yaml).
    return (
        <View testID={testID} collapsable={false}>
            {children}
            <Animated.View testID={testID ? `${testID}-inset` : undefined} collapsable={false} style={inset} />
        </View>
    );
}
