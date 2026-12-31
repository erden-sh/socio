import { LayoutDashboard } from 'lucide-react';

import { MODULE_IDS } from '@socio/shared/modules';

import type { ClientModule } from '../types';

import { DASHBOARD_CARD_TOOLS, DashboardToolRenderer } from './DashboardToolCard';

/**
 * Dashboards (CB-452): tiles, charts, tables and checks over the
 * person's datasets, personal or in a Space. Behind the `dashboards`
 * flag; the server answers its routes only while the flag is on.
 */
export const dashboardsModule: ClientModule = {
    id: MODULE_IDS.dashboards,
    title: 'modules:title.dashboards',
    description: 'modules.details:description.dashboards',
    icon: LayoutDashboard,
    tone: 'sky',
    order: 46,
    opens: { path: '/dashboards', activeBelow: true },
    sidebar: 'workspace',
    access: ({ workspace }) => !!workspace.flags?.on.includes('dashboards'),
    // A draft a socio saved shows in the chat as a card with Open (the other data tools stay steps).
    toolRenderers: {
        cards: DASHBOARD_CARD_TOOLS,
        Register: DashboardToolRenderer,
    },
};
