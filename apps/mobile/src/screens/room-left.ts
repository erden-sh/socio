import { useIsFocused, useNavigation } from '@react-navigation/native';
import { useEffect, useState, useSyncExternalStore } from 'react';

import { useWorkspaceScope } from '../live';

// Screens that go once the person leaves the room they show (the scope's
// `roomLeaves`, room-leaves.ts): each notes the room's leave generation as it
// shows the room and goes when it rises, a leave while it showed. A screen
// opened later, the person having joined again on another client, notes the
// new generation and stays.

/** Whether the person left room `roomId` from this phone since this screen began showing it. */
export function useLeftWhileShown(roomId: string): boolean {
    const { roomLeaves } = useWorkspaceScope();
    const [shown, setShown] = useState(() => ({ roomId, at: roomLeaves.generation(roomId) }));
    const now = useSyncExternalStore(roomLeaves.subscribe, () => roomLeaves.generation(roomId));
    if (shown.roomId !== roomId) {
        // Another room in the same screen: from its generation now.
        setShown({ roomId, at: now });
        return false;
    }
    return now > shown.at;
}

/**
 * A chat's page: pops itself once the person left its room, whatever shows
 * over it (the room's sheets close themselves). The Chat screen calls it, not
 * its Room: the leave's delete takes the room out of the chat list, which
 * unmounts the Room, while the screen stays.
 */
export function useLeaveClosesChat(roomId: string): void {
    const navigation = useNavigation();
    const left = useLeftWhileShown(roomId);
    useEffect(() => {
        if (left && navigation.canGoBack()) {
            navigation.goBack();
        }
    }, [left, navigation]);
}

/** A room's sheet: closes once the person left the room, as soon as it is on top again (its own sheets gone). */
export function useCloseWhenLeft(roomId: string, waiting: boolean): void {
    const navigation = useNavigation();
    const focused = useIsFocused();
    const left = useLeftWhileShown(roomId);
    useEffect(() => {
        if (left && focused && !waiting && navigation.canGoBack()) {
            navigation.goBack();
        }
    }, [left, focused, waiting, navigation]);
}
