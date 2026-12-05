import { Platform, TextInput, useWindowDimensions } from 'react-native';

import { SELECT_TEXT_HINT, SELECT_TEXT_TITLE, selectableText, selectableView } from '../chat/select-text';
import type { Words } from '../i18n/words';
import { useColorValue } from '../theme/native-colors';
import { Text } from '../ui';
import { textMetrics } from '../ui/type-scale';

import type { RouteSheetContent } from './route-sheet';

// The message menu's Select text (src/chat/select-text.ts): the message's
// words in a tall native sheet (`useRouteSheet`), selectable with the
// system's handles, so any part can be copied or shared from the system's
// own selection menu.

/** The words, selectable: a read-only text input on iOS, selectable text on Android. */
function SelectableWords({ text }: { text: string }) {
    const { fontScale } = useWindowDimensions();
    const words = selectableText(text);
    const accent = useColorValue('primary');
    if (selectableView(Platform.OS) === 'read-only-input') {
        return (
            <TextInput
                testID="select-text-words"
                value={words}
                editable={false}
                multiline
                // The sheet's ScrollView scrolls; the text view grows to its words.
                scrollEnabled={false}
                accessibilityLabel={words}
                className="text-foreground"
                style={[textMetrics('body', fontScale, Platform.OS), { padding: 0 }]}
                selectionColor={accent}
            />
        );
    }
    return (
        <Text testID="select-text-words" selectable selectionColor={accent}>
            {words}
        </Text>
    );
}

/** The sheet Select text opens for a message's `text`, its title and hint said with the screen's `say`. */
export const selectTextSheet = (text: string, say: (line: Words) => string): RouteSheetContent => ({
    testID: 'select-text-sheet',
    title: say(SELECT_TEXT_TITLE),
    subtitle: say(SELECT_TEXT_HINT),
    tall: true,
    body: <SelectableWords text={text} />,
});
