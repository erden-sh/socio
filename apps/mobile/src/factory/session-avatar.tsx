import { View } from 'react-native';

import { useColorValue, useToneColor } from '../theme/native-colors';
import { useScheme } from '../theme/scheme';
import { theme } from '../theme/theme';
import { AppSymbol, Text, useCardSurface } from '../ui';

import type { AvatarLook } from './session-avatar-view';

// The one session avatar every session row uses (board S1's rows, P2's Sessions, P4's Session row): a round tile
// with its project's letter in the project's tone, and at its lower right the agent's badge, ringed in what it sits
// on so it reads as cut out of the tile. Sizes are the board's (`.c-av`, `.c-agent`): 52 pt round, the letter 20 pt
// bold, the badge 22 pt, 3 pt past the edge, a 2.5 pt ring, its mark 12 pt. It is hidden from screen readers: each
// row's label says the agent (session-avatar-view.ts agentWords).

export const AVATAR_PT = 52;
const BADGE_PT = 22;
const BADGE_OUT_PT = 3;
const RING_PT = 2.5;
const MARK_PT = 12;

export function SessionAvatar({
    look,
    surface = 'screen',
    testID,
}: {
    readonly look: AvatarLook;
    /** What it sits on: the page (Sessions' plain list) or a card (P2, P4); the badge's ring takes its color. */
    readonly surface?: 'screen' | 'card';
    readonly testID?: string;
}) {
    const tones = theme[useScheme()].tones;
    const letterColor = useToneColor(look.tone);
    const markColor = useToneColor(look.badge?.tone ?? look.tone);
    // The ring takes what the avatar sits on, as native colors (iOS's system colors are objects, not strings):
    // a card's surface, or the page's, the screen token `Screen` draws.
    const card = useCardSurface().backgroundColor;
    const page = useColorValue('screen');
    const ring = surface === 'card' && card !== undefined ? card : page;
    return (
        <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{ width: AVATAR_PT, height: AVATAR_PT }}
            testID={testID}
        >
            <View
                style={{
                    width: AVATAR_PT,
                    height: AVATAR_PT,
                    borderRadius: AVATAR_PT / 2,
                    backgroundColor: tones[look.tone].tiles[surface],
                    alignItems: 'center',
                    justifyContent: 'center',
                }}
            >
                <Text variant="title3" weight="bold" style={{ color: letterColor }}>
                    {look.letter}
                </Text>
            </View>
            {look.badge === null ? null : (
                <View
                    testID={testID === undefined ? undefined : `${testID}-badge`}
                    style={{
                        position: 'absolute',
                        // The ring sits outside the 22 pt badge, as the board's box-shadow does.
                        right: -(BADGE_OUT_PT + RING_PT),
                        bottom: -(BADGE_OUT_PT + RING_PT),
                        width: BADGE_PT + RING_PT * 2,
                        height: BADGE_PT + RING_PT * 2,
                        borderRadius: BADGE_PT / 2 + RING_PT,
                        borderWidth: RING_PT,
                        borderColor: ring,
                        backgroundColor: tones[look.badge.tone].tiles[surface],
                        alignItems: 'center',
                        justifyContent: 'center',
                    }}
                >
                    <AppSymbol
                        name={look.badge.icon}
                        size={MARK_PT}
                        weight="bold"
                        filled={look.badge.filled}
                        color={{ value: markColor }}
                    />
                </View>
            )}
        </View>
    );
}
