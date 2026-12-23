import type { ReactNode } from 'react';

import { CoverLayer } from './cover-layer';

// Update Socio over the workspace (CB-553): the workspace's screens stay
// mounted underneath, so a form being filled in (New Space, New room, an
// issue's edits) keeps what was typed while the gate is up, and is as it was
// once the server takes this app again. The cover's rules (over native sheets
// on iOS, nothing underneath reachable, the keyboard and Android's back) are
// cover-layer.tsx's.

export function UpdateGateLayer({ closed, gate, children }: { closed: boolean; gate: ReactNode; children: ReactNode }) {
    return (
        <CoverLayer closed={closed} cover={gate} testID="update-gate">
            {children}
        </CoverLayer>
    );
}
