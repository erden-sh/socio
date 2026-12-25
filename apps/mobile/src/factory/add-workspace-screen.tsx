import { useNavigation } from '@react-navigation/native';
import { useEffect, useRef, useState } from 'react';
import { Image } from 'react-native';

import RULO from '../../assets/factory/icon-512.png';
import { addByLink } from '../data/first-screen';
import { useSay } from '../i18n/use-t';
import { useRootState } from '../navigation/root-gate';
import { FIRST_SCREEN_COPY, firstScreenView, type LinkState } from '../net/first-screen';
import { CANCEL } from '../net/sign-in-copy';
import { cancelAdding } from '../platform/active-scope';
import { discardStaged, openKnown, probe, stage } from '../platform/add-workspace';
import { useHardwareBack } from '../platform/hardware-back';
import { takeSignInAgain } from '../platform/session';
import { BUILD_VARIANT } from '../platform/variant';
import { workspaceLinks } from '../platform/workspace-link';
import { FirstScreenWays, LinkCard } from '../screens/first-screen-parts';
import { Screen, Text } from '../ui';

import { FactoryButton } from './phone-ui';

// The Factory app's first screen (onboarding step 1, memos/factory-ux): "Add a workspace", Rulo above it, and
// the ways into a Socio workspace. It is Socio's Add workspace (screens/add-workspace.tsx) with the Factory's
// words and without the invite-link row: an invite link opens the Socio app, since this app claims no links
// yet. The QR scanner and the typed address lead to the same Socio screens (address, confirm, sign in).

export function FactoryAddWorkspaceScreen() {
    const navigation = useNavigation();
    const say = useSay();
    const [link, setLink] = useState<LinkState | null>(null);
    const controller = useRef<AbortController | null>(null);
    // Adding another: a workspace is on the device to go back to.
    const adding = useRootState().active !== null;
    useHardwareBack(adding ? cancelAdding : null);
    const view = firstScreenView({ adding, testBuild: false, link });
    const ways = view.ways.filter((way) => way.id !== 'invite');

    useEffect(() => {
        // What a kill left staged, before anything new is.
        discardStaged().catch((error: unknown) => console.warn('[add-workspace] staging not cleared', error));
        return () => controller.current?.abort();
    }, []);

    useEffect(() => {
        // Sign in again (an ended session): straight on to SignIn, with this screen under it.
        const again = takeSignInAgain();
        if (again !== null) {
            navigation.navigate('SignIn', again);
        }
    }, [navigation]);

    useEffect(() => {
        // A workspace link the QR scanner read: the one waiting at mount, then each that comes while this shows.
        const check = async () => {
            const taken = workspaceLinks.take();
            if (taken === null) {
                return;
            }
            controller.current?.abort();
            const own = new AbortController();
            controller.current = own;
            setLink({ step: 'checking', host: taken.host });
            const outcome = await addByLink(taken, BUILD_VARIANT, own.signal, {
                probe,
                stage,
                openKnown,
                testBuild: false,
            });
            if (controller.current !== own) {
                return;
            }
            if (outcome.kind === 'found') {
                setLink(null);
                navigation.navigate('ConfirmWorkspace', outcome.workspace);
            } else if (outcome.kind === 'problem') {
                setLink({ step: 'refused', host: taken.host, ...outcome.problem });
            } else if (outcome.kind === 'failure') {
                setLink({ step: 'refused', host: taken.host, line: FIRST_SCREEN_COPY.failure, detail: null });
            } else {
                setLink(null);
            }
        };
        void check();
        return workspaceLinks.listen(() => void check());
    }, [navigation]);

    return (
        <Screen testID="factory-add-workspace-screen" centered>
            <Image source={RULO} style={{ width: 96, height: 96, borderRadius: 22 }} accessibilityIgnoresInvertColors />
            <Text accessibilityRole="header" variant="heading" className="text-center">
                Add a workspace
            </Text>
            <Text variant="subheadline" tone="muted" className="text-center">
                Factory signs in with your Socio workspace. Get into it one of these ways.
            </Text>
            {view.link === null ? null : <LinkCard link={view.link} />}
            <FirstScreenWays
                ways={ways}
                onScan={() => navigation.navigate('ScanQr')}
                onAddress={() => navigation.navigate('WorkspaceAddress')}
            />
            {view.cancel ? (
                <FactoryButton
                    variant="ghost"
                    label={say(CANCEL)}
                    onPress={cancelAdding}
                    testID="add-workspace-cancel"
                />
            ) : null}
        </Screen>
    );
}
