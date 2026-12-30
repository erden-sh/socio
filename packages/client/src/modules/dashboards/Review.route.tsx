import { useParams, type LoaderFunctionArgs } from 'react-router';

import { routeI18n } from '../../i18n/page-i18n';
import { revalidateOn } from '../../lib/page-loader';
import { crumbTitleFor } from '../../shell/crumb-title';
import type { RouteHandle } from '../../shell/shell-context';

import { PublishReview } from './PublishReview';

// dashboards and blocks, which the route inlines.
export const handle: RouteHandle = {
    // The page publishes the dashboard's title once loaded (useCrumbTitle): no third crumb before, never a wrong name.
    crumb: ({ params, title, t }) => {
        const name = crumbTitleFor(title, params.id);
        // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
        return [{ label: t('dashboards:title'), to: '/dashboards' }, ...(name ? [{ label: name }] : [])];
    },
};

/** `/dashboards/:id/review`: what to look over before the dashboard is published. */
export async function loader({ context }: LoaderFunctionArgs) {
    return { i18n: await routeI18n(context, 'dashboards:review') };
}
export const shouldRevalidate = revalidateOn({ search: false });

export default function ReviewRoute() {
    const { id = '' } = useParams();
    return <PublishReview key={id} id={id} />;
}
