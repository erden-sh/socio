import { useSyncExternalStore } from 'react';
import { Modal, type ModalProps } from 'react-native';

import { appCover } from '../shell/cover-state';

// The app's only React Native Modal (socio-179). On Android a Modal is a dialog window of its own,
// above the activity and so above the app lock's cover (cover-layer.tsx), so while the lock covers
// it is `visible={false}`: the native dialog goes, and nothing of it shows or takes a touch over the
// lock. The component stays mounted, so whoever renders it keeps its state (a prompt's text) and it
// comes back as it was once unlocked. Hiding it is no cancel: React Native calls `onRequestClose`
// only for Android's back and iOS's swipe, never for a `visible` change. Every Modal in `src/` is
// this one (tests/shell/cover-dialogs.test.ts).

/** Whether the app lock covers the app now (`appCover`), for a component. */
export function useCovered(): boolean {
    return useSyncExternalStore(appCover.subscribe, appCover.covered);
}

/** React Native's Modal, hidden while the app lock covers. */
export function CoverAwareModal(props: ModalProps) {
    const covered = useCovered();
    return <Modal {...props} visible={props.visible !== false && !covered} />;
}
