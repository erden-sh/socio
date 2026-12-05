import type { LoaderFunctionArgs } from 'react-router';

import { routeI18n } from '../../i18n/page-i18n';
import { revalidateOn } from '../../lib/page-loader';
import type { RouteHandle } from '../../shell/shell-context';

// dashboards, which the route inlines.
export const handle: RouteHandle = {
    // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
    crumb: ({ t }) => [{ label: t('dashboards:title') }],
};

/** `/dashboards`: the list loads in the browser; the loader inlines the words. */
export async function loader({ context }: LoaderFunctionArgs) {
    return { i18n: await routeI18n(context, 'dashboards') };
}
export const shouldRevalidate = revalidateOn({ search: false });

export { DashboardList as default } from './DashboardList';
