import { lazy, Suspense } from 'react';
import type { LoaderFunctionArgs } from 'react-router';

import { routeI18n } from '../i18n/page-i18n';
import { revalidateOn } from '../lib/page-loader';

import { importOrReload } from './chunk-reload';
import { useFlag } from './flags';
import { Home } from './Home';

// Its own chunk: where the flag is off, none of it is fetched.
const HomeNow = lazy(() => importOrReload(() => import('./home-now/HomeNow')));

/** The launcher, or the assembled Home where `home-now` is on (socio-196). */
export default function HomeRoute() {
    return useFlag('home-now') ? (
        <Suspense fallback={null}>
            <HomeNow />
        </Suspense>
    ) : (
        <Home />
    );
}

/** Its namespaces (route-namespaces.json), inlined with the page; once a visit, as they don't change with the params. */
export async function loader({ context }: LoaderFunctionArgs) {
    return { i18n: await routeI18n(context, 'home') };
}
export const shouldRevalidate = revalidateOn({ search: false });
