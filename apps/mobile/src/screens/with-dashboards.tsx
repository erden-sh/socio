import { type ReactNode, useEffect } from 'react';

import { useCollections, useLiveQuery, useWorkspaceScope } from '../live';
import { dashboardsOn } from '../shell/dashboards';
import { shellQuery, shellRows } from '../shell/queries';
import { askForDashboards } from '../sync/dashboard-reader';

import { NotHere } from './not-here';

/**
 * Its content while the workspace has Dashboards. A link reaches a screen with the flag off too, and the flag
 * can go off while one is open: then nothing of them shows, what the phone kept included.
 */
export function WithDashboards({ route, children }: { route: 'Dashboards' | 'Dashboard'; children: ReactNode }) {
    const { data } = useLiveQuery({ query: shellQuery(useCollections()) });
    const { workspace } = shellRows(data);
    return workspace === null || dashboardsOn(workspace) ? children : <Off route={route} />;
}

function Off({ route }: { route: 'Dashboards' | 'Dashboard' }) {
    const scope = useWorkspaceScope();
    useEffect(() => void askForDashboards(scope), [scope]);
    return <NotHere route={route} testID="dashboards-off" />;
}
