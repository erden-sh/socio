import { useEffect, useState } from 'react';

import { useWorkspaceScope } from '../live';
import { useScreenFocused } from '../navigation/screen-focus';
import { createCatchUp } from '../sync/catch-up';

/**
 * While the screen is in view, `read`s again once the server answers anything, if `behind` says the
 * last read got no answer (catch-up.ts). `read` resolves with whether it is behind still.
 */
export function useCatchUp(behind: () => boolean, read: () => Promise<boolean>) {
    const { scheduler } = useWorkspaceScope();
    const focused = useScreenFocused();
    const [catchUp] = useState(() => createCatchUp());
    useEffect(
        () => (focused ? scheduler.onAnswered(() => catchUp.answered(behind, read)) : undefined),
        [scheduler, focused, catchUp, behind, read],
    );
}
