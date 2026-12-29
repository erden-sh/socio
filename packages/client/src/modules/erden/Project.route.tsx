import { useParams, type LoaderFunctionArgs } from 'react-router';

import { routeI18n } from '../../i18n/page-i18n';
import { revalidateOn } from '../../lib/page-loader';
import { crumbTitleFor } from '../../shell/crumb-title';
import type { RouteHandle } from '../../shell/shell-context';

import { ProjectPage } from './ProjectPage';

// erden, which the route inlines.
export const handle: RouteHandle = {
    // The page publishes the project's name once loaded (useCrumbTitle): never a wrong one before.
    crumb: ({ params, title, t }) => {
        const name = crumbTitleFor(title, params.id);
        // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
        return [{ label: t('erden:title'), to: '/erden' }, ...(name ? [{ label: name }] : [])];
    },
};

/** `/erden/:id`: the project loads in the browser; the loader inlines the words. */
export async function loader({ context }: LoaderFunctionArgs) {
    return { i18n: await routeI18n(context, 'erden:project') };
}
// The file and the save in the address are the page's own to apply.
export const shouldRevalidate = revalidateOn({ search: false });

export default function ProjectRoute() {
    const { id = '' } = useParams();
    return <ProjectPage key={id} id={id} />;
}
