import type { LocalAuthenticationOptions, LocalAuthenticationResult } from 'expo-local-authentication';

import { type AppLockAuth, appLockMethod, appLockOutcome } from '../shell/app-lock';

// The app lock's prompt (src/shell/app-lock.ts) on expo-local-authentication:
// Face ID or Touch ID through LocalAuthentication on iOS (the passcode after
// failed tries, LAPolicyDeviceOwnerAuthentication), androidx.biometric's
// BiometricPrompt on Android with the screen lock allowed (DEVICE_CREDENTIAL),
// weak biometrics (face unlock) included. The module is handed in, so
// tests/platform runs this against a fake. Nothing here leaves the phone.

/** What the binding needs of expo-local-authentication. */
export interface LocalAuthenticationModule {
    getEnrolledLevelAsync(): Promise<number>;
    supportedAuthenticationTypesAsync(): Promise<number[]>;
    authenticateAsync(options: LocalAuthenticationOptions): Promise<LocalAuthenticationResult>;
}

export function createLocalAuthentication(module: LocalAuthenticationModule, os: 'ios' | 'android'): AppLockAuth {
    return {
        method: async () => {
            const [level, types] = await Promise.all([
                module.getEnrolledLevelAsync(),
                module.supportedAuthenticationTypesAsync(),
            ]);
            return appLockMethod(os, level, types);
        },
        authenticate: async (prompt) => {
            try {
                // The system's own words for Cancel and Use Passcode, in the phone's language.
                return appLockOutcome(
                    await module.authenticateAsync({
                        promptMessage: prompt,
                        disableDeviceFallback: false,
                        biometricsSecurityLevel: 'weak',
                    }),
                );
            } catch (error) {
                console.warn('[app-lock] the prompt failed', error);
                return 'failed';
            }
        },
    };
}
