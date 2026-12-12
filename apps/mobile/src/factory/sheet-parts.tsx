import { Platform, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '../ui';
import { keyboardScroll } from '../ui/keyboard-scroll';

// A Factory form sheet's parts (the Inbox's sheets, a task's info): a scrolling body on the sheet's
// color that keeps its fields above the keyboard, and a centered head.

export function SheetBody({ children, testID }: { readonly children: React.ReactNode; readonly testID: string }) {
    const insets = useSafeAreaInsets();
    return (
        <ScrollView
            testID={testID}
            className="bg-sheet"
            contentContainerClassName="gap-4 px-5 pt-6"
            contentContainerStyle={{ paddingBottom: 16 + insets.bottom }}
            // The answer field and the actions below it stay above the keyboard (as route-sheet.tsx).
            automaticallyAdjustKeyboardInsets
            {...keyboardScroll(Platform.OS)}
        >
            {children}
        </ScrollView>
    );
}

export function SheetHead({ title, subtitle }: { readonly title: string; readonly subtitle: string }) {
    return (
        <View className="items-center gap-0.5">
            <Text variant="headline" numberOfLines={1}>
                {title}
            </Text>
            <Text variant="footnote" tone="muted">
                {subtitle}
            </Text>
        </View>
    );
}
