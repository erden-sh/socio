import { LayoutDashboard, Sheet } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import type { DashboardListResponse } from '@socio/shared/dashboards/api';
import type { SpaceItemsResponse } from '@socio/shared/spaces/space-items';

import { useFlag } from '../../shell/flags';

import { datasetPath, useListPoll } from '@/components/nav-spaces';

/** A dashboard taken back leaves an open page within half a minute, as the dashboard itself does. */
const DASHBOARDS_EVERY_MS = 30_000;

interface Other {
    id: string;
    title: string;
    /** What a dashboard says it is for, when it does. */
    about?: string;
}

const publishedOnes = (answer: unknown): Other[] =>
    (answer as DashboardListResponse).dashboards
        // A draft is only its author's, who finds it under Dashboards.
        .filter((dashboard) => dashboard.status === 'published')
        .map(({ id, title, description }) => ({ id, title, about: description }));
const datasetsOf = (answer: unknown): Other[] =>
    (answer as SpaceItemsResponse).items.flatMap(({ kind, id, title }) => (kind === 'dataset' ? { id, title } : []));

/**
 * What a Space holds besides its pages: its published dashboards and its
 * datasets, each a link. The server lists only what the person may open, and
 * anything else goes without a word here: no count, no note.
 */
export function SpaceOthers({ spaceId }: { spaceId: string }) {
    const { t } = useTranslation(['spaces']);
    const space = encodeURIComponent(spaceId);
    const shows = useFlag('dashboards');
    const dashboards = useListPoll(`/dashboards?space=${space}`, shows, publishedOnes, {
        topic: 'dashboards',
        error: t('spaces:others.dashboards-error'),
        every: DASHBOARDS_EVERY_MS,
    });
    const datasets = useListPoll(`/spaces/${space}/items`, true, datasetsOf, {
        topic: `space:${spaceId}`,
        spaceId,
        error: t('spaces:others.datasets-error'),
    });
    return (
        <>
            {shows && (
                <Others
                    {...dashboards}
                    heading={t('spaces:others.dashboards')}
                    icon={<LayoutDashboard aria-hidden />}
                    to={(id) => `/dashboards/${encodeURIComponent(id)}`}
                />
            )}
            <Others {...datasets} heading={t('spaces:others.datasets')} icon={<Sheet aria-hidden />} to={datasetPath} />
        </>
    );
}

function Others({
    entries,
    error,
    heading,
    icon,
    to,
}: {
    entries: Other[];
    error: string;
    heading: string;
    icon: ReactNode;
    to: (id: string) => string;
}) {
    if (!entries.length) {
        // One that failed isn't one that has none.
        return error ? (
            <p role="status" className="my-8 text-sm text-muted-foreground">
                {error}
            </p>
        ) : null;
    }
    return (
        <section aria-label={heading} data-slot="space-others" className="my-8">
            <h2 className="m-0 mb-3 text-sm font-medium text-muted-foreground">{heading}</h2>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {entries.map(({ id, title, about }) => (
                    <li key={id}>
                        <Link
                            to={to(id)}
                            className="flex min-h-11 items-center gap-3 rounded-lg border bg-card px-4 py-2.5 text-sm text-foreground no-underline hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"
                        >
                            {icon}
                            <span className="min-w-0">
                                <span className="block font-medium [overflow-wrap:anywhere]">{title}</span>
                                {about && (
                                    <span className="block text-muted-foreground [overflow-wrap:anywhere]">
                                        {about}
                                    </span>
                                )}
                            </span>
                        </Link>
                    </li>
                ))}
            </ul>
        </section>
    );
}
