import { useSyncExternalStore } from 'react';
import { ActivityIndicator, Image, StyleSheet, View } from 'react-native';

import RULO from '../../assets/factory/icon-512.png';
import { rootState } from '../navigation/root-gate';
import { Button, Screen, Text } from '../ui';

import { clearPluginStop, pluginState } from './plugin-gate';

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

/** Step 6, "<workspace> doesn't have Factory": the way out is Switch workspace, back to Add a workspace. */
export function StoppedScreen({
    workspace,
    why,
}: {
    readonly workspace: string;
    readonly why: 'missing' | 'forbidden';
}) {
    const switchWorkspace = () => {
        clearPluginStop();
        // With another workspace on the phone this opens Add a workspace over it; with none it is the gate already.
        rootState.setAdding(true);
    };
    return (
        <Screen testID="factory-plugin-stopped" centered>
            <Image source={RULO} style={{ width: 96, height: 96, borderRadius: 22 }} accessibilityIgnoresInvertColors />
            <Text accessibilityRole="header" variant="heading" className="text-center">
                {why === 'missing' ? `${workspace} doesn’t have Factory` : `You can’t use Factory in ${workspace}`}
            </Text>
            <Text variant="subheadline" tone="muted" className="text-center">
                {why === 'missing'
                    ? 'This workspace hasn’t added the Factory plugin. A workspace admin can add it in Socio, under Settings › Plugins.'
                    : 'This workspace has Factory, but your account isn’t allowed to use it. Ask a workspace admin to give you access.'}
            </Text>
            <View className="self-stretch gap-3">
                <Button label="Switch workspace" onPress={switchWorkspace} testID="factory-switch-workspace" />
            </View>
        </Screen>
    );
}

/** What draws over the app while the plugin check runs or has stopped the sign-in; null otherwise. */
export function PluginOverlay() {
    const { status } = useSyncExternalStore(pluginState.subscribe, pluginState.get);
    if (status.kind === 'checking') {
        return (
            <View style={StyleSheet.absoluteFill} className="bg-background">
                <CheckingScreen workspace={status.workspace} />
            </View>
        );
    }
    return status.kind === 'stopped' ? (
        <View style={StyleSheet.absoluteFill} className="bg-background">
            <StoppedScreen workspace={status.workspace} why={status.why} />
        </View>
    ) : null;
}
