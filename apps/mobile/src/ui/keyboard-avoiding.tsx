import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { findNodeHandle, type LayoutChangeEvent, type View } from 'react-native';
import { KeyboardAvoidingView, KeyboardControllerNative, KeyboardEvents } from 'react-native-keyboard-controller';

import { keyboardOffsetInWindow } from './keyboard-scroll';

/**
 * keyboard-controller's KeyboardAvoidingView (`behavior="padding"`) that reads its place on screen
 * again each time the keyboard comes, not only at its first layout. `automaticOffset` reads it once,
 * when the view first lays out: a page whose content is ready on its first frame (an issue already in
 * the phone's copy) lays out before Android attaches the pushed screen to the window, reads a top of 0,
 * and lifts by the header's height too little (180 px at 420 dpi). Nothing lays the view out again, so
 * it kept that: an issue's comment box, which sits right on the keyboard (KeyboardFooter), stayed under
 * it. `keyboardWillShow` comes before the lift's first frame, and a place that hasn't changed changes
 * nothing. Every screen that lifts itself for the keyboard uses it (an issue, New chat and the first
 * run, File an issue, New room, New Space, the page editors), so none reads its place only once: File
 * an issue and New room, ready on their first frame too, read 0 for their sheet's own bar, and their
 * forms ended 231 px (420 dpi) under the keyboard.
 */
export function KeyboardAvoidingScreen({
    children,
    extraOffset = 0,
    testID,
}: {
    children: ReactNode;
    /** Room kept above the keyboard on top of the view's place (the page editor's toolbar, which rides on it). */
    extraOffset?: number;
    testID?: string;
}) {
    const ref = useRef<View>(null);
    const layoutY = useRef(0);
    const [offset, setOffset] = useState(0);
    const measure = useCallback(() => {
        const tag = findNodeHandle(ref.current);
        if (tag === null || tag === undefined) {
            return;
        }
        KeyboardControllerNative.viewPositionInWindow(tag)
            .then((position) => setOffset(keyboardOffsetInWindow(position.y, layoutY.current)))
            .catch(() => {});
    }, []);
    useEffect(() => {
        const shown = KeyboardEvents.addListener('keyboardWillShow', measure);
        return () => shown.remove();
    }, [measure]);
    const onLayout = useCallback(
        (event: LayoutChangeEvent) => {
            layoutY.current = event.nativeEvent.layout.y;
            measure();
        },
        [measure],
    );
    return (
        <KeyboardAvoidingView
            ref={ref}
            behavior="padding"
            keyboardVerticalOffset={offset + extraOffset}
            onLayout={onLayout}
            style={{ flex: 1 }}
            testID={testID}
        >
            {children}
        </KeyboardAvoidingView>
    );
}
