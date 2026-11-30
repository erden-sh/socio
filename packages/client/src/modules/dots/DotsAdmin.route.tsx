import { useParams, type LoaderFunctionArgs } from 'react-router';

import { routeI18n } from '../../i18n/page-i18n';
import { revalidateOn } from '../../lib/page-loader';
import type { RouteHandle } from '../../shell/shell-context';

import { DotAdminDetailPage, DotsAdminPage } from './DotsAdminPage';

// dots, which both routes inline.
export const handle: RouteHandle = {
    crumb: ({ params, t }) =>
        params.dotId
            ? // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
              [{ label: t('dots:title'), to: '/admin/dots' }]
            : // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
              [{ label: t('dots:title') }],
};

/**
 * `/admin/dots` and `/admin/dots/:dotId`: the lists load in the browser;
 * this loader inlines the pages' words (route-namespaces.json).
 */
export async function loader({ context, params }: LoaderFunctionArgs) {
    return { i18n: await routeI18n(context, params.dotId ? 'admin-dot' : 'admin-dots') };
}
export const shouldRevalidate = revalidateOn({ search: false });

/** `/admin/dots` and `/admin/dots/:dotId` (admins; the gate sends members home). */
export default function DotsAdminRoute() {
    const { dotId } = useParams();
    return dotId ? <DotAdminDetailPage dotId={dotId} /> : <DotsAdminPage />;
}
