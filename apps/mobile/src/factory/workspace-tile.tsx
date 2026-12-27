import { WorkspaceLogo } from '../screens/workspace-logo';
import { Squircle, Text } from '../ui';

import { workspaceLetter, workspaceTile } from './tab-bar-view';

// A workspace's picture in the Factory app (board I1, U1): its own logo in its squircle, or, with none on the
// phone, its letter tile, never the bundled mascot.

export function WorkspacePicture({
    name,
    logoPath,
    size,
}: {
    readonly name: string;
    readonly logoPath: string | null;
    readonly size: number;
}) {
    return logoPath === null ? (
        <WorkspaceTile name={name} size={size} />
    ) : (
        <WorkspaceLogo path={logoPath} size={size} />
    );
}

/** The board's `.ws-logo`: a squircle with the workspace's letter in white, bold. */
export function WorkspaceTile({ name, size }: { readonly name: string; readonly size: number }) {
    const tile = workspaceTile(name);
    return (
        <Squircle size={size} color={tile}>
            <Text
                variant={size > 32 ? 'title3' : 'subheadline'}
                weight="bold"
                maxFontSizeMultiplier={1}
                style={{ color: tile.letter }}
            >
                {workspaceLetter(name)}
            </Text>
        </Squircle>
    );
}
