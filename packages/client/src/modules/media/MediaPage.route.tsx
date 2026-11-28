import { useLoaderData, type ClientLoaderFunctionArgs, type LoaderFunctionArgs } from 'react-router';

import type { MediaKind } from '@socio/shared/media-types';

import { routeI18n } from '../../i18n/page-i18n';
import { preloadNamespaces } from '../../i18n/page-instance';
import { revalidateOn } from '../../lib/page-loader';
import { web } from '../../lib/web-context';
import type { RouteHandle } from '../../shell/shell-context';

import { MediaPage, type MediaSeed } from './MediaPage';

// media, which the route inlines.
export const handle: RouteHandle = {
    // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
    crumb: ({ t }) => [{ label: t('media:title') }],
};

/** The folder, search and kind the address opens (`?folder=`, `?q=`, `?kind=`). */
function queryOf(request: Request): MediaSeed['query'] {
    const params = new URL(request.url).searchParams;
    return {
        folder: params.get('folder') ?? '',
        q: params.get('q') ?? '',
        kind: (params.get('kind') ?? '') as MediaKind | '',
    };
}

/**
 * The folder the address opens: its first 100 files, its subfolders and
 * the tree, as `/api/media` lists them for this user, and the route's
 * namespaces (route-namespaces.json), asked for together. Previews (the
 * files' bodies) stay in the browser.
 */
export async function loader({ context, request }: LoaderFunctionArgs) {
    const { services } = web(context);
    const query = queryOf(request);
    const [i18n, seed] = await Promise.all([
        routeI18n(context, 'media'),
        services.user().then(async (user): Promise<MediaSeed | null> => {
            if (!user) {
                return null;
            }
            const listing = await services.media({
                folder: query.folder || undefined,
                q: query.q.trim() || undefined,
                kind: query.kind || undefined,
            });
            return listing && { query, listing };
        }),
    ]);
    return { i18n, seed };
}

/**
 * A navigation in the browser: the route's words, and at the same time
 * its dialogs' and the preview's (media.dialogs, media.preview), so a
 * click doesn't wait for them.
 */
export function clientLoader({ serverLoader }: ClientLoaderFunctionArgs) {
    void preloadNamespaces(['media.dialogs', 'media.preview']);
    return serverLoader<typeof loader>();
}
// A folder or search picked on the page loads there, as before.
export const shouldRevalidate = revalidateOn({ search: false });

export default function MediaRoute() {
    const { seed } = useLoaderData<typeof loader>();
    return <MediaPage initial={seed ?? undefined} />;
}
