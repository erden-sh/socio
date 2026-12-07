import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { Platform } from 'react-native';

import { onPlatform } from '../navigation/presets';
import { ROUTES } from '../navigation/routes';
import { ScreenBoundary } from '../navigation/screen-boundary';
import { ConfirmWorkspaceScreen } from '../screens/confirm-workspace';
import { LockScreen } from '../screens/lock';
import { ScanQrScreen } from '../screens/scan-qr';
import { SheetSignInScreen } from '../screens/sheet-sign-in';
import { SignInScreen } from '../screens/sign-in';
import { SignInCodeScreen } from '../screens/sign-in-code';
import { SocialCodeScreen } from '../screens/social-code';
import { WorkspaceAddressScreen } from '../screens/workspace-address';
import { hasLiquidGlass } from '../ui';

import { FactoryAddWorkspaceScreen } from './add-workspace-screen';

// The Factory app's way into a Socio workspace (memos/factory-ux, Onboarding): Socio's own screens, the same
// ones Socio's gate shows with no workspace on the phone, under the Factory's first screen. The route names are
// Socio's, because the screens navigate to each other by name; each takes the preset the route table gives it.
// Whether Apple, Google or the system sign-in sheet shows is the build's own config (platform/social-sign-in.ts,
// sheet-sign-in.ts): the Factory build has none of those, so the sign-in offers an email and password, or a code.

const preset = (name: keyof typeof ROUTES) => onPlatform(ROUTES[name].preset, Platform.OS, hasLiquidGlass());

/** The screens with no workspace on the phone (the gate's `add-workspace`). */
export const FactoryOnboarding = createNativeStackNavigator({
    screenOptions: ({ theme }) => ({ headerTintColor: theme.colors.text }),
    screenLayout: (props) => <ScreenBoundary {...props} />,
    screens: {
        AddWorkspace: { screen: FactoryAddWorkspaceScreen, options: preset('AddWorkspace') },
        WorkspaceAddress: { screen: WorkspaceAddressScreen, options: preset('WorkspaceAddress') },
        ScanQr: { screen: ScanQrScreen, options: preset('ScanQr') },
        ConfirmWorkspace: { screen: ConfirmWorkspaceScreen, options: preset('ConfirmWorkspace') },
        SignIn: { screen: SignInScreen, options: preset('SignIn') },
        SheetSignIn: { screen: SheetSignInScreen, options: preset('SheetSignIn') },
        SignInCode: { screen: SignInCodeScreen, options: preset('SignInCode') },
        SocialCode: { screen: SocialCodeScreen, options: preset('SocialCode') },
    },
});

/** The screen for a workspace whose copy is locked (the gate's `locked`): sign in again, or another workspace. */
export const FactoryLocked = createNativeStackNavigator({
    screenOptions: ({ theme }) => ({ headerTintColor: theme.colors.text }),
    screenLayout: (props) => <ScreenBoundary {...props} />,
    screens: {
        Lock: { screen: LockScreen, options: preset('Lock') },
    },
});
