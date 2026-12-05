import { useParams, type LoaderFunctionArgs } from 'react-router';

import { routeI18n } from '../../i18n/page-i18n';
import { revalidateOn } from '../../lib/page-loader';
import type { RouteHandle } from '../../shell/shell-context';

import { DashboardEditor } from './DashboardEditor';

// dashboards, which the route inlines.
export const handle: RouteHandle = {
    // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
    crumb: ({ t }) => [{ label: t('dashboards:title'), to: '/dashboards' }],
};

/** `/dashboards/new` and `/dashboards/:id/edit`: the JSON editor, for internal deployments. */
export async function loader({ context, params }: LoaderFunctionArgs) {
    return { i18n: await routeI18n(context, params.id ? 'dashboards:edit' : 'dashboards:new') };
}
export const shouldRevalidate = revalidateOn({ search: false });

export default function EditorRoute() {
    const { id } = useParams();
    return <DashboardEditor key={id ?? 'new'} {...(id ? { id } : {})} />;
}
