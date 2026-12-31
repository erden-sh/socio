import { useParams, type LoaderFunctionArgs } from 'react-router';

import { routeI18n } from '../../i18n/page-i18n';
import { revalidateOn } from '../../lib/page-loader';
import { useFlag } from '../../shell/flags';
import { useShell } from '../../shell/shell-context';

import { NewerParts } from './NewerParts';
import { PageUnavailable } from './PageUnavailable';

// As the review page's: the ratio's name once it is loaded.
export { handle } from './Review.route';

/** `/metrics/:id/newer-parts`: a ratio beside itself over the newer versions of its parts. */
export async function loader({ context }: LoaderFunctionArgs) {
    return { i18n: await routeI18n(context, 'dashboards:newer-parts') };
}
export const shouldRevalidate = revalidateOn({ search: false });

export default function NewerPartsRoute() {
    const { id = '' } = useParams();
    const me = useShell().workspace.user.id;
    // Another person's page once somebody else signs in, in another tab too.
    return useFlag('metrics') ? <NewerParts key={`${me} ${id}`} name={id} /> : <PageUnavailable />;
}
