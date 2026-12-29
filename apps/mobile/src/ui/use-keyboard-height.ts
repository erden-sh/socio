import { useLayoutEffect, useState } from 'react';
import { KeyboardController, KeyboardEvents } from 'react-native-keyboard-controller';

const shown = () => (KeyboardController.isVisible() ? (KeyboardController.state()?.height ?? 0) : 0);

/**
 * The keyboard's height, 0 while it is hidden: from keyboard-controller's will-show and will-hide events, so
 * it is set as the keyboard starts to move, not once it has. One already up counts from the start.
 */
export function useKeyboardHeight(): number {
    const [height, setHeight] = useState(shown);
    // As the screen is laid out: a field that focuses as it opens brings the keyboard right after.
    useLayoutEffect(() => {
        const show = KeyboardEvents.addListener('keyboardWillShow', (event) => setHeight(event.height));
        const hide = KeyboardEvents.addListener('keyboardWillHide', () => setHeight(0));
        return () => {
            show.remove();
            hide.remove();
        };
    }, []);
    return height;
}
