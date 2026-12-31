import { View } from 'react-native';

import { useSay } from '../i18n/use-t';
import { erdenPhone } from '../i18n/words';
import { useNativeBar } from '../navigation/native-bar';
import { Screen } from '../ui';
import { EmptyState, useWayBack } from '../ui/empty-state';

/** In place of a page whose feature is off in the workspace: a link or an open screen can still lead there. */
export function NotHere({ route, testID }: { route: string; testID: string }) {
    const say = useSay();
    const back = useWayBack(route);
    useNativeBar({ title: '' });
    return (
        <View testID={testID} className="flex-1 bg-screen" collapsable={false}>
            <Screen edges={['right', 'bottom', 'left']}>
                <EmptyState headline={say(erdenPhone('off'))} action={back} />
            </Screen>
        </View>
    );
}
