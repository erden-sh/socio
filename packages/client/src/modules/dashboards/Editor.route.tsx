import { useParams, useSearchParams, type LoaderFunctionArgs } from 'react-router';

import { routeI18n } from '../../i18n/page-i18n';
import { revalidateOn } from '../../lib/page-loader';
import { crumbTitleFor } from '../../shell/crumb-title';
import type { RouteHandle } from '../../shell/shell-context';

import { DashboardEditor } from './DashboardEditor';
import { AskForDashboard } from './new-dashboard';

// dashboards, which the route inlines.
export const handle: RouteHandle = {
    // The page publishes the dashboard's title once loaded (useCrumbTitle): no third crumb before, never a wrong name.
    crumb: ({ params, title, t }) => {
        const name = crumbTitleFor(title, params.id);
        // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
        return [{ label: t('dashboards:title'), to: '/dashboards' }, ...(name ? [{ label: name }] : [])];
    },
};

/**
 * `/dashboards/new` and `/dashboards/:id/edit`: the JSON editor. Without
 * `?advanced`, a new dashboard is asked of a socio in the Ask panel: the
 * address goes to the list with the panel open (older links still work).
 */
export async function loader({ context, params }: LoaderFunctionArgs) {
    return { i18n: await routeI18n(context, params.id ? 'dashboards:edit' : 'dashboards:new') };
}
export const shouldRevalidate = revalidateOn({ search: false });

export default function EditorRoute() {
    const { id } = useParams();
    const [params] = useSearchParams();
    // A new dashboard starts by asking a socio; the JSON editor is behind "Advanced".
    if (!id && !params.has('advanced')) {
        return <AskForDashboard />;
    }
    return <DashboardEditor key={id ?? 'new'} {...(id ? { id } : {})} />;
}
