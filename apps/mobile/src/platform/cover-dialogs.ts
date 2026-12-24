import { Platform } from 'react-native';

import { dismissDialogs } from '../../modules/socio-device';
import type { CoverState } from '../shell/cover-state';

// Android's own dialogs above the app lock's cover (socio-179). The cover is a view over the
// activity's root (screens/cover-layer.tsx), and React Native's Alert and the date picker are
// DialogFragments, drawn in windows of their own above the activity, so their text and buttons
// would stay in reach over the lock. As the cover closes, socio-device dismisses them all, which
// both libraries answer as a cancel (Alert's `onDismiss`, the picker's dismissed action), never as
// a button press: no action runs, and the person opens it again after unlocking. The app's one
// React Native Modal hides itself instead (screens/cover-aware-modal.tsx). iOS draws its alerts in
// a window above the cover too, but nothing runs there yet (socio-device's README).

/** Follows `cover`: each time it closes on Android, the shown dialogs go. Returns the unfollow. */
export function dismissDialogsWhenCovered(cover: CoverState): () => void {
    if (Platform.OS !== 'android') {
        return () => {};
    }
    return cover.subscribe(() => {
        if (!cover.covered()) {
            return;
        }
        dismissDialogs().then(
            (count) => {
                if (count > 0) {
                    console.log(`[app-lock] dismissed ${count} dialog(s) under the cover`);
                }
            },
            // A development client built before the call lands here too.
            (error: unknown) => console.warn('[app-lock] the dialogs were not dismissed', error),
        );
    });
}
