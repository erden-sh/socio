import { useParams, type LoaderFunctionArgs } from 'react-router';

import { routeI18n } from '../../i18n/page-i18n';
import { revalidateOn } from '../../lib/page-loader';
import { crumbTitleFor } from '../../shell/crumb-title';
import { useFlag } from '../../shell/flags';
import type { RouteHandle } from '../../shell/shell-context';

import { METRICS_PATH } from './DashboardsNav';
import { MetricPage } from './MetricPage';
import { PageUnavailable } from './PageUnavailable';

export const handle: RouteHandle = {
    // The metric's name once it is loaded, never a wrong one before.
    crumb: ({ params, title, t }) => {
        const name = crumbTitleFor(title, params.id);
        return [
            // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
            { label: t('dashboards:title'), to: '/dashboards' },
            // oxlint-disable-next-line socio/translate-in-components -- as above
            { label: t('dashboards:nav.metrics'), to: METRICS_PATH },
            ...(name ? [{ label: name }] : []),
        ];
    },
};

/** `/metrics/:id`: one metric by itself. */
export async function loader({ context }: LoaderFunctionArgs) {
    return { i18n: await routeI18n(context, 'dashboards:metric') };
}
export const shouldRevalidate = revalidateOn({ search: false });

export default function MetricRoute() {
    const { id = '' } = useParams();
    return useFlag('metrics') ? <MetricPage key={id} name={id} /> : <PageUnavailable />;
}
