import type { LoaderFunctionArgs } from 'react-router';

import { routeI18n } from '../../i18n/page-i18n';
import { revalidateOn } from '../../lib/page-loader';
import { useFlag } from '../../shell/flags';
import type { RouteHandle } from '../../shell/shell-context';

import { MetricsPage } from './MetricsPage';
import { PageUnavailable } from './PageUnavailable';

export const handle: RouteHandle = {
    crumb: ({ t }) => [
        // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
        { label: t('dashboards:title'), to: '/dashboards' },
        // oxlint-disable-next-line socio/translate-in-components -- as above
        { label: t('dashboards:nav.metrics') },
    ],
};

/** `/dashboards/metrics`: the list loads in the browser; the loader inlines the words. */
export async function loader({ context }: LoaderFunctionArgs) {
    return { i18n: await routeI18n(context, 'dashboards:metrics') };
}
export const shouldRevalidate = revalidateOn({ search: false });

export default function MetricsRoute() {
    return useFlag('metrics') ? <MetricsPage /> : <PageUnavailable />;
}
