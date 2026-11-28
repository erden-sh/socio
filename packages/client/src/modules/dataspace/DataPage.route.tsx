import { useLoaderData, type ClientLoaderFunctionArgs, type LoaderFunctionArgs } from 'react-router';

import { routeI18n } from '../../i18n/page-i18n';
import { preloadNamespaces } from '../../i18n/page-instance';
import { revalidateOn } from '../../lib/page-loader';
import { web } from '../../lib/web-context';
import type { RouteHandle } from '../../shell/shell-context';

import { DataPage } from './DataPage';

// dataspace, which the route inlines.
export const handle: RouteHandle = {
    // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
    crumb: ({ t }) => [{ label: t('dataspace:title') }],
};

/**
 * The user's datasets, grants per Dot and usage (what `/api/data` returns
 * them, without the file list: Media lists files), and the route's
 * namespaces (route-namespaces.json), asked for together. The audit tab
 * loads its own when opened.
 */
export async function loader({ context }: LoaderFunctionArgs) {
    const { services } = web(context);
    const [i18n, data] = await Promise.all([
        routeI18n(context, 'data'),
        services.user().then((user) => (user ? services.data() : null)),
    ]);
    return { i18n, data };
}

/**
 * A navigation in the browser: the route's words, and at the same time
 * its delete confirmation's (dataspace.dialogs), so a click doesn't wait
 * for them.
 */
export function clientLoader({ serverLoader }: ClientLoaderFunctionArgs) {
    void preloadNamespaces(['dataspace.dialogs']);
    return serverLoader<typeof loader>();
}
// `?tab=` only picks what shows.
export const shouldRevalidate = revalidateOn({ search: false, polled: true });

export default function DataRoute() {
    const { data } = useLoaderData<typeof loader>();
    return <DataPage initial={data ?? undefined} />;
}
