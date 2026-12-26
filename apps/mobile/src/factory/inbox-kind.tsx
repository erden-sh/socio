import type { ReactNode } from 'react';
import { View } from 'react-native';

import { useToneColor } from '../theme/native-colors';
import { Text, ToneTile } from '../ui';

import type { KindLook } from './inbox-view';

// An Inbox card's first line (board I1): the kind's icon on a tile in its tone, the kind's word in that
// tone, who it's from, and its corner (how long ago, or the time left). A card its task left behind (not
// answered) is drawn quiet: a slate tile and a muted word.

/** I1's tile, 26 pt on the card. */
const TILE_PT = 26;

export function KindHead({
    look,
    word,
    who,
    project = null,
    corner,
    quiet = false,
}: {
    readonly look: KindLook;
    readonly word: string;
    readonly who: string;
    /** Its project, after " · ": never cut, so a long `who` gives way to it (card-project.ts). */
    readonly project?: string | null;
    readonly corner: ReactNode;
    readonly quiet?: boolean;
}) {
    const color = useToneColor(look.tone);
    return (
        <View className="flex-row items-center gap-2">
            <ToneTile tone={quiet ? 'slate' : look.tone} icon={look.icon} surface="card" size={TILE_PT} />
            <Text variant="footnote" weight="semibold" tone="muted" style={quiet ? undefined : { color }}>
                {word}
            </Text>
            <View className="min-w-0 flex-1 flex-row">
                <Text variant="footnote" tone="muted" className="min-w-0 shrink" numberOfLines={1}>
                    {who}
                </Text>
                {project === null ? null : (
                    <Text variant="footnote" tone="muted" className="shrink-0" numberOfLines={1}>
                        {` · ${project}`}
                    </Text>
                )}
            </View>
            {corner}
        </View>
    );
}

/** I1's Finished row's lead: the result's tile, 32 pt. */
export function ResultTile({ look }: { readonly look: KindLook }) {
    return <ToneTile tone={look.tone} icon={look.icon} surface="card" size={32} />;
}
