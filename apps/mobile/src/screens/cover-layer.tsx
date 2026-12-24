import { type ReactNode, useEffect } from 'react';
import { BackHandler, Keyboard, Platform, StyleSheet, View } from 'react-native';
import { FullWindowOverlay } from 'react-native-screens';

// A cover over the app's screens, which stay mounted underneath: Update Socio
// (CB-553, update-gate-layer.tsx) and the app lock (app-lock.tsx). While `closed`:
// - what the cover covers, on each platform:
//   - iOS: a FullWindowOverlay (react-native-screens), which is no window of its
//     own: its container is added as the app window's last subview as the cover
//     closes, so it sits above what the navigator presented natively before
//     (page sheets, form sheets, modals), which a plain view would sit under.
//     React Native's Alert and Alert.prompt (the text prompt on iOS) show in a
//     window of their own at UIWindowLevelAlert + 1 (RCTAlertController), above
//     the app's window: for the app lock (appCover) those windows are hidden
//     while it covers and shown again as it opens (platform/cover-dialogs.ts,
//     socio-device's setDialogsCovered);
//   - Android: a view over the activity's root, which holds the navigator's
//     sheets and modals too. Dialogs are windows of their own above the
//     activity, so for the app lock they hide while it covers and come back as
//     they were: the one React Native Modal (the text prompt,
//     cover-aware-modal.tsx), and every DialogFragment (Alert, the date picker;
//     setDialogsCovered), never dismissed, so nothing is canceled.
//   The native menus (@react-native-menu/menu) are dismissed as the app lock
//   closes, on both platforms (setDialogsCovered, socio-181);
// - the cover is opaque edge to edge, in the screen color: the safe areas (the
//   home indicator's strip, Android's edge-to-edge system bars) are painted by
//   the cover itself, never left to its content, so nothing underneath shows
//   through below it;
// - nothing underneath takes a touch or a screen reader's focus
//   (`pointerEvents`, `importantForAccessibility`, `accessibilityElementsHidden`),
//   and the cover is the accessibility modal;
// - the keyboard goes down as it closes, and Android's back is the cover's, so
//   it never navigates the hidden stack (the newest listener runs first, and
//   this one is added as it closes).
// The tree's shape doesn't depend on `closed`, so closing and opening never
// mounts the screens again. `testID` names its two views:
// `<testID>-underneath` and `<testID>-cover`.

export function CoverLayer({
    closed,
    cover,
    children,
    testID,
}: {
    closed: boolean;
    cover: ReactNode;
    children: ReactNode;
    testID: string;
}) {
    useEffect(() => {
        if (!closed) {
            return undefined;
        }
        Keyboard.dismiss();
        const subscription = BackHandler.addEventListener('hardwareBackPress', () => true);
        return () => subscription.remove();
    }, [closed]);
    return (
        <View style={styles.fill}>
            <View
                style={[styles.fill, { pointerEvents: closed ? 'none' : 'auto' }]}
                importantForAccessibility={closed ? 'no-hide-descendants' : 'auto'}
                accessibilityElementsHidden={closed}
                testID={`${testID}-underneath`}
            >
                {children}
            </View>
            {closed ? <Cover testID={`${testID}-cover`}>{cover}</Cover> : null}
        </View>
    );
}

function Cover({ children, testID }: { children: ReactNode; testID: string }) {
    const cover = (
        <View style={StyleSheet.absoluteFill} className="bg-screen" accessibilityViewIsModal testID={testID}>
            {children}
        </View>
    );
    return Platform.OS === 'ios' ? <FullWindowOverlay>{cover}</FullWindowOverlay> : cover;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
