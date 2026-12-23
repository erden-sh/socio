import { useState } from 'react';
import { Pressable, Switch, View } from 'react-native';

import { useSay } from '../i18n/use-t';
import { APP_LOCK_OS, chooseAppLock, useAppLockSettings } from '../platform/app-lock';
import { APP_LOCK_COPY, APP_LOCK_SECTION, appLockRow } from '../shell/app-lock';
import { useScheme } from '../theme/scheme';
import { colorsOf } from '../theme/theme';
import { Text } from '../ui';

import { Section } from './shell-parts';

// Settings' app lock (src/shell/app-lock.ts): "Lock Socio with Face ID"
// (Touch ID, a fingerprint, face unlock, the passcode or the screen lock, by what the phone
// has), the phone's own choice, with its note as the section's footer. Turning it
// on asks the system's prompt first and keeps the choice only once it unlocked.
// While a workspace requires the lock the row shows it on and can't change, and
// the footer names the workspaces; with nothing to unlock with it is off and
// says what to set up. A switch, so it needs no workspace open.

export function AppLockSection() {
    const say = useSay();
    const colors = colorsOf(useScheme());
    const lock = useAppLockSettings();
    const row = appLockRow(lock, APP_LOCK_OS);
    const [busy, setBusy] = useState(false);
    const prompt = say(APP_LOCK_COPY.prompt);
    const disabled = row.disabled || busy;
    const toggle = () => {
        if (disabled) {
            return;
        }
        setBusy(true);
        chooseAppLock(!row.on, prompt)
            .catch((error: unknown) => console.warn('[settings] could not keep the app lock', error))
            .finally(() => setBusy(false));
    };
    return (
        <Section title={say(APP_LOCK_SECTION)} testID="settings-app-lock-section" footer={say(row.note)}>
            <Pressable
                testID="settings-app-lock"
                accessibilityRole="switch"
                accessibilityLabel={say(row.title)}
                accessibilityHint={say(row.note)}
                accessibilityState={{ checked: row.on, disabled }}
                disabled={disabled}
                onPress={toggle}
                className="flex-row items-center gap-3 p-3"
                style={{ minHeight: 44 }}
            >
                <View className="min-w-0 flex-1">
                    <Text>{say(row.title)}</Text>
                </View>
                {/* The row is the switch for screen readers; this one only shows the state. */}
                <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                    <Switch
                        testID="settings-app-lock-switch"
                        value={row.on}
                        disabled={disabled}
                        onValueChange={toggle}
                        trackColor={{ false: colors.input, true: colors.primary }}
                        ios_backgroundColor={colors.input}
                    />
                </View>
            </Pressable>
        </Section>
    );
}
