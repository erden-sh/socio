import { useLoaderData, type ClientLoaderFunctionArgs, type LoaderFunctionArgs } from 'react-router';

import { routeI18n } from '../../i18n/page-i18n';
import { preloadNamespaces } from '../../i18n/page-instance';
import { revalidateOn } from '../../lib/page-loader';
import { web } from '../../lib/web-context';
import type { RouteHandle } from '../../shell/shell-context';

import { OperatorPage, PLATFORM_ON_DEMAND } from './OperatorPage';

export const handle: RouteHandle = {
    crumb: ({ t }) => [
        // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
        { label: t('settings:title'), to: '/settings' },
        // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
        { label: t('settings:sections.operator') },
    ],
};

/**
 * The inference backends and settings (operators; the gate sends everyone
 * else home), and the route's namespaces (route-namespaces.json), asked
 * for together. The running work changes on its own, and the other cards
 * ask their own: they load in the browser, with their words (on demand).
 */
export async function loader({ context }: LoaderFunctionArgs) {
    const { services } = web(context);
    const [i18n, initial] = await Promise.all([
        routeI18n(context, 'operator'),
        services.user().then((user) => (user ? services.inference() : null)),
    ]);
    return { i18n, initial };
}

/**
 * A navigation in the browser: the route's data and words, and at the
 * same time the cards' words, which load on demand, so the cards don't
 * wait for them after the page shows.
 */
export function clientLoader({ serverLoader }: ClientLoaderFunctionArgs) {
    void preloadNamespaces(PLATFORM_ON_DEMAND);
    return serverLoader<typeof loader>();
}
export const shouldRevalidate = revalidateOn();

export default function OperatorRoute() {
    const { initial } = useLoaderData<typeof loader>();
    return <OperatorPage initial={initial ?? undefined} />;
}
