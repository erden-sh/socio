import { type ReactNode, useSyncExternalStore } from 'react';
import { ActivityIndicator, Image, View } from 'react-native';

import RULO from '../../assets/factory/icon-512.png';
import { rootState } from '../navigation/root-gate';
import { CoverLayer } from '../screens/cover-layer';
import { Screen, Text } from '../ui';

import { FactoryButton } from './phone-ui';
import { clearPluginStop, pluginState, type StopReason, stopCopy } from './plugin-gate';

// The Factory app's two screens around the plugin check (onboarding steps 4 and 6, memos/factory-ux). They
// draw over everything while the check asks and when it said no, because the sign-in that asked has not
// committed anything: nothing of the workspace is on the phone to navigate to.

/** Step 4, "Checking <workspace> for Factory": shown only while the check waits. */
export function CheckingScreen({ workspace }: { readonly workspace: string }) {
    return (
        <Screen testID="factory-plugin-checking" centered>
            <Image source={RULO} style={{ width: 96, height: 96, borderRadius: 22 }} accessibilityIgnoresInvertColors />
            <ActivityIndicator />
            <Text accessibilityRole="header" variant="heading" className="text-center">
                {`Checking ${workspace} for Factory`}
            </Text>
            <Text variant="subheadline" tone="muted" className="text-center">
                Signed in. Looking for the Factory plugin in this workspace.
            </Text>
        </Screen>
    );
}

/** Step 6, "<workspace> doesn't have Factory" (or why else it stopped): the way out is Switch workspace, back to Add a workspace. */
export function StoppedScreen({ workspace, reason }: { readonly workspace: string; readonly reason: StopReason }) {
    const copy = stopCopy(reason, workspace);
    const switchWorkspace = () => {
        clearPluginStop();
        // With another workspace on the phone this opens Add a workspace over it; with none it is the gate already.
        rootState.setAdding(true);
    };
    return (
        <Screen testID="factory-plugin-stopped" centered>
            <Image source={RULO} style={{ width: 96, height: 96, borderRadius: 22 }} accessibilityIgnoresInvertColors />
            <Text accessibilityRole="header" variant="heading" className="text-center">
                {copy.title}
            </Text>
            <Text variant="subheadline" tone="muted" className="text-center">
                {copy.body}
            </Text>
            <View className="self-stretch gap-3">
                <FactoryButton label="Switch workspace" onPress={switchWorkspace} testID="factory-switch-workspace" />
            </View>
        </Screen>
    );
}

/**
 * The app's screens (`children`), covered while the plugin check runs or has stopped the sign-in: Socio's
 * `CoverLayer`, so the sign-in form underneath takes no touch, focus or Back and the keyboard goes down.
 */
export function PluginCoverLayer({ children }: { readonly children: ReactNode }) {
    const { status } = useSyncExternalStore(pluginState.subscribe, pluginState.get);
    const cover =
        status.kind === 'checking' ? (
            <CheckingScreen workspace={status.workspace} />
        ) : status.kind === 'stopped' ? (
            <StoppedScreen workspace={status.workspace} reason={status.reason} />
        ) : null;
    return (
        <CoverLayer closed={cover !== null} cover={cover} testID="factory-plugin">
            {children}
        </CoverLayer>
    );
}
