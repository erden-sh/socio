import { useParams, type LoaderFunctionArgs } from 'react-router';

import { routeI18n } from '../../i18n/page-i18n';
import { revalidateOn } from '../../lib/page-loader';
import { crumbTitleFor } from '../../shell/crumb-title';
import type { RouteHandle } from '../../shell/shell-context';

import { DashboardPage } from './DashboardPage';

// dashboards, blocks and charts, which the route inlines.
export const handle: RouteHandle = {
    // The page publishes the dashboard's title once loaded (useCrumbTitle): no third crumb before, never a wrong name.
    crumb: ({ params, title, t }) => {
        const name = crumbTitleFor(title, params.id);
        // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
        return [{ label: t('dashboards:title'), to: '/dashboards' }, ...(name ? [{ label: name }] : [])];
    },
};

/**
 * `/dashboards/:id`: the definition and its run load in the browser, as
 * the viewer, with the settings the address and their state hold; the
 * loader inlines the words.
 */
export async function loader({ context }: LoaderFunctionArgs) {
    return { i18n: await routeI18n(context, 'dashboards:dashboard') };
}
// A setting in the address is the page's own to apply.
export const shouldRevalidate = revalidateOn({ search: false });

export default function DashboardRoute() {
    const { id = '' } = useParams();
    return <DashboardPage key={id} id={id} />;
}
