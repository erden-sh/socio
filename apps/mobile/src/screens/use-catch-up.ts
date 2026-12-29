import { useEffect, useState } from 'react';

import { useWorkspaceScope } from '../live';
import { useScreenFocused } from '../navigation/screen-focus';
import { type CatchUpSource, createCatchUp } from '../sync/catch-up';

/**
 * While the screen is in view, `read`s again once the server answers anything, if `behind` says the
 * last read got no answer (catch-up.ts).
 */
export function useCatchUp({ behind, outage, read }: CatchUpSource) {
    const { scheduler } = useWorkspaceScope();
    const focused = useScreenFocused();
    const [catchUp] = useState(() => createCatchUp());
    useEffect(
        () => (focused ? scheduler.onAnswered(() => catchUp.answered({ behind, outage, read })) : undefined),
        [scheduler, focused, catchUp, behind, outage, read],
    );
}
