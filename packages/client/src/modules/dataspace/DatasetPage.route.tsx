import { useLoaderData, type ClientLoaderFunctionArgs, type LoaderFunctionArgs } from 'react-router';

import { routeI18n } from '../../i18n/page-i18n';
import { preloadNamespaces } from '../../i18n/page-instance';
import { revalidateOn } from '../../lib/page-loader';
import { web } from '../../lib/web-context';
import type { RouteHandle } from '../../shell/shell-context';

import { DatasetPage } from './DatasetPage';

// dataspace, which the route inlines.
export const handle: RouteHandle = {
    crumb: ({ t }) => [
        // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
        { label: t('dataspace:title'), to: '/data' },
        // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
        { label: t('dataspace:crumb-dataset') },
    ],
};

/**
 * One dataset the user may see, with its tables' schema and sizes, and
 * the route's namespaces (route-namespaces.json), asked for together. Its
 * rows, queries and audit stay in the browser (they are asked for with
 * their own limits). The dataset is null for one that isn't theirs or is
 * gone.
 */
export async function loader({ context, params }: LoaderFunctionArgs) {
    const { services } = web(context);
    const [i18n, dataset] = await Promise.all([
        routeI18n(context, 'data:dataset'),
        params.datasetId ? services.user().then((user) => (user ? services.dataset(params.datasetId!) : null)) : null,
    ]);
    return { i18n, dataset };
}

/**
 * A navigation in the browser: the route's words, and at the same time
 * its dialogs' (dataspace.dialogs), so a click doesn't wait for them.
 */
export function clientLoader({ serverLoader }: ClientLoaderFunctionArgs) {
    void preloadNamespaces(['dataspace.dialogs']);
    return serverLoader<typeof loader>();
}
export const shouldRevalidate = revalidateOn({ params: ['datasetId'] });

export default function DatasetRoute() {
    const { dataset } = useLoaderData<typeof loader>();
    return <DatasetPage initial={dataset} />;
}
