import { useLoaderData, type ClientLoaderFunctionArgs, type LoaderFunctionArgs } from 'react-router';

import { isAdmin } from '@socio/shared/roles';

import { routeI18n } from '../../i18n/page-i18n';
import { preloadNamespaces } from '../../i18n/page-instance';
import { revalidateOn } from '../../lib/page-loader';
import { web } from '../../lib/web-context';
import type { RouteHandle } from '../../shell/shell-context';

import { LearningPage } from './LearningPage';
import type { LearningSeed } from './LearningView';

// learning, which the route inlines: Learning for admins, Skills for members.
export const handle: RouteHandle = {
    crumb: ({ admin, t }) => [
        // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
        { label: admin ? t('learning:crumb') : t('learning:crumb-member') },
    ],
};

/**
 * The page's first screen, and the route's namespaces (route-namespaces.json),
 * asked for together: for admins, the containers and the first one's runs
 * and first page of proposals (without their bodies, which a proposal's
 * review reads; "Load more" reads the next pages); for members, the
 * published skills. Analyzes stay in the browser.
 */
export async function loader({ context }: LoaderFunctionArgs) {
    const [i18n, initial] = await Promise.all([routeI18n(context, 'learning'), seed(context)]);
    return { i18n, initial };
}

/**
 * A navigation in the browser: the route's data and words, and at the same
 * time an admin's review words (a proposal's review and the scopes form),
 * which load on demand.
 */
export function clientLoader({ serverLoader }: ClientLoaderFunctionArgs) {
    void preloadNamespaces(['learning.review']);
    return serverLoader<typeof loader>();
}

async function seed(context: LoaderFunctionArgs['context']): Promise<LearningSeed | null> {
    const { services } = web(context);
    const user = await services.user();
    if (!user) {
        return null;
    }
    if (!isAdmin(user)) {
        const skills = await services.learningSkills();
        return skills && { admin: false, skills };
    }
    const containers = await services.learningContainers();
    if (!containers) {
        return null;
    }
    const first = containers[0];
    return {
        admin: true,
        containers,
        open: first ? await services.learningContainer(first.id) : null,
    };
}
export const shouldRevalidate = revalidateOn({ polled: true });

export default function LearningRoute() {
    const { initial } = useLoaderData<typeof loader>();
    return <LearningPage initial={initial ?? undefined} />;
}
