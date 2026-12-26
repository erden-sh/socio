import { Alert } from 'react-native';

import { signOut, unsentItems } from '../platform/sign-out';
import { signOutQuestion } from '../shell/account';

// Sign out of a workspace, asking first when it has unsent items: Account's (account.tsx) and the Factory app's
// workspace menu's (factory/tab-bar.tsx), one flow.

/** Signs out of workspace `id`, asking first when it has unsent items. Cancel, back and a tap outside keep it. */
export async function askThenSignOut(id: string): Promise<void> {
    const question = signOutQuestion(await unsentItems(id));
    if (question !== null) {
        const confirmed = await new Promise<boolean>((resolve) => {
            Alert.alert(
                question.title,
                question.message,
                [
                    { text: question.cancel, style: 'cancel', onPress: () => resolve(false) },
                    { text: question.confirm, style: 'destructive', onPress: () => resolve(true) },
                ],
                { cancelable: true, onDismiss: () => resolve(false) },
            );
        });
        if (!confirmed) {
            return;
        }
    }
    await signOut(id);
}
