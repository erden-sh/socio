import { useParams, type LoaderFunctionArgs } from 'react-router';

import { routeI18n } from '../../i18n/page-i18n';
import { revalidateOn } from '../../lib/page-loader';

import { CompareVersions } from './CompareVersions';

// As the review page's: the dashboard's title once it is loaded.
export { handle } from './Review.route';

/** `/dashboards/:id/compare`: its metrics' newer versions beside the ones it uses. */
export async function loader({ context }: LoaderFunctionArgs) {
    return { i18n: await routeI18n(context, 'dashboards:compare') };
}
export const shouldRevalidate = revalidateOn({ search: false });

export default function CompareRoute() {
    const { id = '' } = useParams();
    return <CompareVersions key={id} id={id} />;
}
