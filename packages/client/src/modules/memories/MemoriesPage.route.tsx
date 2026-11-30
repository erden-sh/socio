import { useLoaderData, type ClientLoaderFunctionArgs, type LoaderFunctionArgs } from 'react-router';

import { routeI18n } from '../../i18n/page-i18n';
import { preloadNamespaces } from '../../i18n/page-instance';
import { revalidateOn } from '../../lib/page-loader';
import { web } from '../../lib/web-context';
import type { RouteHandle } from '../../shell/shell-context';

import { MemoriesPage } from './MemoriesPage';

// memories and memories.episodes, which the route inlines.
export const handle: RouteHandle = {
    // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
    crumb: ({ t }) => [{ label: t('memories:title') }],
};

/**
 * The user's own profile, memories and proposals (`/api/memories`), and
 * the route's namespaces (route-namespaces.json), asked for together.
 */
export async function loader({ context }: LoaderFunctionArgs) {
    const { services } = web(context);
    const [i18n, initial] = await Promise.all([
        routeI18n(context, 'memories'),
        services.user().then((user) => (user ? services.memories() : null)),
    ]);
    return { i18n, initial };
}

/**
 * A navigation in the browser: the route's data and words, and at the same
 * time its dialogs' words, which load on demand.
 */
export function clientLoader({ serverLoader }: ClientLoaderFunctionArgs) {
    void preloadNamespaces(['memories.dialogs']);
    return serverLoader<typeof loader>();
}
export const shouldRevalidate = revalidateOn({ polled: true });

export default function MemoriesRoute() {
    const { initial } = useLoaderData<typeof loader>();
    return <MemoriesPage initial={initial ?? undefined} />;
}
