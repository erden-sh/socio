import { setDialogsCovered } from '../../modules/socio-device';
import type { CoverState } from '../shell/cover-state';

// The dialogs above the app lock's cover (socio-179). Each platform shows them in windows above
// the cover (screens/cover-layer.tsx): on Android React Native's Alert and the date picker are
// DialogFragments, windows over the activity; on iOS Alert and Alert.prompt are a window above the
// app's. On every change of the cover, socio-device hides them (closed) or shows them again
// (open). Hidden, never dismissed: no callback runs, no ask's promise is left waiting, and a
// confirmation open before a quick trip to another app is still there after it. The native menus
// (@react-native-menu/menu) are dismissed instead as it closes (socio-181). The app's one
// React Native Modal hides itself instead (screens/cover-aware-modal.tsx).

/** Follows `cover`: on each change the dialogs hide or show again. Returns the unfollow. */
export function coverDialogsWith(cover: CoverState): () => void {
    return cover.subscribe(() => {
        const covered = cover.covered();
        setDialogsCovered(covered).then(
            (count) => {
                if (count > 0) {
                    console.log(`[app-lock] ${covered ? 'hid' : 'showed again'} ${count} dialog(s)`);
                }
            },
            // A development client built before the call lands here too.
            (error: unknown) => console.warn('[app-lock] the dialogs were not covered', error),
        );
    });
}
