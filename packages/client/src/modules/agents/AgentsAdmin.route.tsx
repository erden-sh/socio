import type { LoaderFunctionArgs } from 'react-router';

import { routeI18n } from '../../i18n/page-i18n';
import { revalidateOn } from '../../lib/page-loader';
import type { RouteHandle } from '../../shell/shell-context';

import { AgentsAdminPage } from './AgentsAdminPage';

// agents, which the route inlines.
export const handle: RouteHandle = {
    // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
    crumb: ({ t }) => [{ label: t('agents:title') }],
};

/**
 * `/admin/agents`: the grants load in the browser; this loader inlines the
 * page's words (route-namespaces.json).
 */
export async function loader({ context }: LoaderFunctionArgs) {
    return { i18n: await routeI18n(context, 'admin-agents') };
}
export const shouldRevalidate = revalidateOn({ search: false });

/** `/admin/agents` (admins; the gate sends members home). */
export default function AgentsAdminRoute() {
    return <AgentsAdminPage />;
}
