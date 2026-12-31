import { LayoutDashboard, Sheet } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import type { DashboardListResponse } from '@socio/shared/dashboards/api';
import { compareText } from '@socio/shared/locale';
import type { SpaceItemsResponse } from '@socio/shared/spaces/space-items';

import { useFlag } from '../../shell/flags';

import { datasetPath, useListPoll } from '@/components/nav-spaces';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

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

/** How many of each show before "Show all": the Space's pages stay the main thing. */
const SHOWN = 3;
const byName = (a: Other, b: Other) => compareText(a.title, b.title) || compareText(a.id, b.id);

/**
 * What a Space holds besides its pages: its published dashboards and its
 * datasets, each a link, always above the pages, whose number would
 * otherwise move them. The server lists only what the person may open, and
 * anything else goes without a word here: no count, no note.
 */
export function SpaceOthers({
    spaceId,
    besidePages,
    hidden,
}: {
    spaceId: string;
    /** The Space has pages: one line for each here. */
    besidePages: boolean;
    /** Out of the way for now, such as during a search of the pages. */
    hidden: boolean;
}) {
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
    if (!(shows && (dashboards.entries.length || dashboards.error)) && !datasets.entries.length && !datasets.error) {
        return null;
    }
    return (
        // Hidden, not gone: what someone unfolded is as it was after a search.
        <div hidden={hidden} className="mb-6">
            <div className={cn('grid gap-x-6 gap-y-5', besidePages && 'lg:grid-cols-2')}>
                {shows && (
                    <Others
                        {...dashboards}
                        oneLine={besidePages}
                        heading={t('spaces:others.dashboards')}
                        icon={<LayoutDashboard aria-hidden />}
                        to={(id) => `/dashboards/${encodeURIComponent(id)}`}
                    />
                )}
                <Others
                    {...datasets}
                    oneLine={besidePages}
                    heading={t('spaces:others.datasets')}
                    icon={<Sheet aria-hidden />}
                    to={datasetPath}
                />
            </div>
        </div>
    );
}

function Others({
    entries,
    error,
    oneLine,
    heading,
    icon,
    to,
}: {
    entries: Other[];
    error: string;
    oneLine: boolean;
    heading: string;
    icon: ReactNode;
    to: (id: string) => string;
}) {
    const { t } = useTranslation(['spaces']);
    const [all, setAll] = useState(false);
    const id = useId();
    if (!entries.length) {
        // One that failed isn't one that has none.
        return error ? (
            <p role="status" className="m-0 text-sm text-muted-foreground">
                {error}
            </p>
        ) : null;
    }
    const sorted = entries.toSorted(byName);
    return (
        <section aria-labelledby={id} data-slot="space-others" className="min-w-0">
            <div className="mb-2 flex min-h-8 items-center justify-between gap-2 pointer-coarse:min-h-11">
                <h2 id={id} className="m-0 text-sm font-medium text-muted-foreground">
                    {heading}
                </h2>
                {entries.length > SHOWN && (
                    <Button
                        variant="ghost"
                        size="sm"
                        className="text-muted-foreground pointer-coarse:min-h-11"
                        aria-describedby={id}
                        onClick={() => setAll(!all)}
                    >
                        {all ? t('spaces:others.show-fewer') : t('spaces:others.show-all', { count: entries.length })}
                    </Button>
                )}
            </div>
            <ul className="m-0 list-none divide-y overflow-hidden rounded-lg border bg-card p-0">
                {(all ? sorted : sorted.slice(0, SHOWN)).map(({ id: entry, title, about }) => (
                    <li key={entry}>
                        <Link
                            to={to(entry)}
                            title={oneLine ? title : undefined}
                            className="flex min-h-10 items-center gap-3 px-3 py-2 text-sm text-foreground no-underline hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-11 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"
                        >
                            {icon}
                            {oneLine ? (
                                <>
                                    <span className="max-w-full min-w-0 truncate font-medium lg:shrink-0 lg:max-w-[60%]">
                                        {title}
                                    </span>
                                    {about && (
                                        <span className="hidden min-w-0 truncate text-muted-foreground lg:block">
                                            {about}
                                        </span>
                                    )}
                                </>
                            ) : (
                                <span className="min-w-0">
                                    <span className="block font-medium [overflow-wrap:anywhere]">{title}</span>
                                    {about && (
                                        <span className="block text-muted-foreground [overflow-wrap:anywhere]">
                                            {about}
                                        </span>
                                    )}
                                </span>
                            )}
                        </Link>
                    </li>
                ))}
            </ul>
        </section>
    );
}
