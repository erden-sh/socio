import { Alert } from 'react-native';

import type { Words } from '../i18n/words';
import { signOut, unsentItems } from '../platform/sign-out';
import { type RemoveWorkspaceQuestion, removeWorkspaceQuestion } from '../shell/workspaces';

// Remove from this device (CB-573): the drawer's long-press menu and Settings'
// row ask the same question (src/shell/workspaces.ts), then sign out of that
// workspace on the phone, as the account sheet's Sign out does
// (platform/sign-out.ts). The caller's `say` (useSay) puts the question
// into words. The app lock's unmet screen asks the same question within its
// cover instead (app-lock.tsx): the cover hides the system's dialogs (socio-179).

/**
 * The question Remove from this device asks for workspace `id`, with the unsent items the phone would
 * lose. The app lock's unmet screen asks it within its cover (app-lock.tsx), never in an alert.
 */
export async function removeWorkspaceAsk(id: string, name: string): Promise<RemoveWorkspaceQuestion> {
    return removeWorkspaceQuestion(name, await unsentItems(id));
}

/** Removes workspace `id` from the phone, once the person said so: its sign-out (platform/sign-out.ts). */
export function removeWorkspace(id: string): Promise<void> {
    return signOut(id);
}

/** Asks, then removes workspace `id` from the phone. Cancel, back and a tap outside keep it. */
export async function askThenRemoveWorkspace(id: string, name: string, say: (line: Words) => string): Promise<void> {
    const question = await removeWorkspaceAsk(id, name);
    const confirmed = await new Promise<boolean>((resolve) => {
        Alert.alert(
            say(question.title),
            say(question.message),
            [
                { text: say(question.cancel), style: 'cancel', onPress: () => resolve(false) },
                { text: say(question.confirm), style: 'destructive', onPress: () => resolve(true) },
            ],
            { cancelable: true, onDismiss: () => resolve(false) },
        );
    });
    if (confirmed) {
        await removeWorkspace(id);
    }
}
