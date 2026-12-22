import { Folder, Plus } from 'lucide-react';

import { useTranslation } from '@socio/i18n/react';
import { MODULE_IDS } from '@socio/shared/modules';
import type { PageTitle } from '@socio/shared/pages/page-library';
import { pageReviewTool } from '@socio/shared/pages/page-review';
import { freshnessLabel, freshnessWhen, type PageSearchResult } from '@socio/shared/pages/page-search';

import { api } from '../../lib/api';
import { useFlag } from '../../shell/flags';
import { searchWords } from '../derive';
import { spacePath } from '../pages/page-navigation';
import type { ClientModule, ModuleContext, PaletteCommand } from '../types';

import { pageCommands, pageHitCommands, type PageWords } from './page-commands';
import { PageReviewRenderer } from './PageReviewRenderer';

import { NavPrivate, NavSpace } from '@/components/nav-spaces';
import { useSidebarNav } from '@/components/sidebar-nav';
import { SidebarGroup, SidebarGroupAction, SidebarGroupLabel, SidebarMenu } from '@/components/ui/sidebar';

/** A palette page entry's words; spaces.nav is in on every page (the sidebar's), so its fallback name and freshness line are too. */
const pageWords = (context: ModuleContext): PageWords => ({
    keywords: searchWords(context, 'modules.details:keywords.page'),
    untitled: context.t('spaces.nav:untitled-page'),
    fresh: (freshness) => {
        const { basis, range, when } = freshnessWhen(freshness);
        // English (the models' words) if the words were ever missing, never a key.
        return context.t(`spaces.nav:fresh.${basis}`, {
            context: range,
            when,
            defaultValue: freshnessLabel(freshness),
        });
    },
});

/** The sidebar's Spaces, each with its page tree. */
function SpacesGroup() {
    const { t } = useTranslation(['spaces.nav']);
    const nav = useSidebarNav();
    const { workspace } = nav.context;
    const datasets = useFlag('datasets-in-spaces');
    return (
        <SidebarGroup data-slot="spaces-group">
            <SidebarGroupLabel>{t('spaces.nav:group')}</SidebarGroupLabel>
            {/* Whoever the server's "create Spaces" permission lets in; a member's is private (CB-181). */}
            {workspace.permissions?.createSpaces && (
                <SidebarGroupAction
                    aria-label={t('spaces.nav:create')}
                    title={t('spaces.nav:create')}
                    onClick={nav.go(nav.onCreateSpace)}
                >
                    <Plus />
                </SidebarGroupAction>
            )}
            <SidebarMenu>
                {/* The person's datasets in no Space, at the top (CB-451). */}
                {datasets && <NavPrivate onNavigate={nav.close} />}
                {workspace.spaces.map((item) => (
                    <NavSpace key={item.id} space={item} onNavigate={nav.close} />
                ))}
            </SidebarMenu>
        </SidebarGroup>
    );
}

/** Spaces: the team's pages, written by the Dots and edited by people. */
export const spacesModule: ClientModule = {
    id: MODULE_IDS.spaces,
    title: 'modules:title.spaces',
    description: 'modules.details:description.spaces',
    icon: Folder,
    tone: 'sky',
    order: 20,
    opens: ({ workspace }) => ({
        path: workspace.spaces[0] ? spacePath(workspace.spaces[0].id) : '/spaces',
    }),
    navGroups: [{ order: 20, component: SpacesGroup }],
    // A Dot's draft for review shows as a card in the chat.
    toolRenderers: {
        cards: [pageReviewTool.name],
        Register: PageReviewRenderer,
    },
    commands: (context) =>
        context.workspace.spaces.map((item): PaletteCommand => ({
            id: `space:${item.id}`,
            label: item.name,
            group: 'Spaces',
            keywords: [...searchWords(context, 'modules.details:keywords.space'), item.description],
            icon: Folder,
            run: ({ navigate }) => navigate(spacePath(item.id)),
        })),
    // Every Space's page titles, fetched when the palette opens.
    loadCommands: async (context, signal) =>
        pageCommands(
            context.workspace.spaces,
            await api<PageTitle[]>('/pages/titles', 'GET', undefined, signal),
            pageWords(context),
        ),
    // Pages by their text, from the server, as the user types.
    search: {
        waiting: (context) => context.t('modules.details:searching-pages'),
        run: async (context, query, { exact }, signal) =>
            pageHitCommands(
                context.workspace.spaces,
                await api<PageSearchResult>(
                    `/spaces/search?${new URLSearchParams({
                        q: query,
                        ...(exact ? { exact: 'true' } : {}),
                    })}`,
                    'GET',
                    undefined,
                    signal,
                ),
                pageWords(context),
            ),
    },
};
