import { DASHBOARD_ROUTE_CODES, type DashboardSummary } from '@socio/shared/dashboards/api';

import type { LineAction } from '../chat/long-press';
import { dashboards, webDashboards, type Words } from '../i18n/words';
import { mayAct } from '../sync/dashboard-reader';
import type { DashboardAction, DashboardSourceError } from '../sync/dashboard-source';

import { ROUTE_COPY } from './dashboards';

// What a person may do to a dashboard on the phone, in words: its ⋯ menu
// (Return to draft, Unshare), the question each action asks and what came of
// it, in the web's sentences (DashboardMenu.tsx) where a system dialog can
// say them. Under Node, as the other view models.

/** The name of the Space a dashboard is in, among the Spaces the phone has; its id when it has none by it. */
export const dashboardSpace = (
    dashboard: Pick<DashboardSummary, 'spaceId'>,
    spaces: readonly { readonly id: string; readonly name: string }[],
): string => spaces.find((space) => space.id === dashboard.spaceId)?.name ?? dashboard.spaceId ?? '';

/** The ⋯ menu's name. */
export const DASHBOARD_MENU = webDashboards('menu.label');
export const PUBLISH = webDashboards('page.publish');
/** Shown while who sees the dashboard is read, before the question. */
export const COUNTING = webDashboards('move.counting');

const MENU: Readonly<Record<string, DashboardAction>> = {
    'dashboard-draft': 'draft',
    'dashboard-unshare': 'unshare',
};
/** The action a menu item names. */
export const menuAction = (name: string): DashboardAction | null => MENU[name] ?? null;

/** The ⋯ menu's items: only what the person may do, so none from a server that doesn't say. */
export function dashboardMenu(dashboard: DashboardSummary, space: string): LineAction[] {
    return [
        ...(mayAct(dashboard, 'draft') ? [{ name: 'dashboard-draft', label: webDashboards('menu.draft') }] : []),
        ...(mayAct(dashboard, 'unshare')
            ? [{ name: 'dashboard-unshare', label: webDashboards('menu.unshare', { space }) }]
            : []),
    ];
}

/** What an action asks before it goes: who gains or loses access, then where the dashboard goes. */
export interface DashboardQuestion {
    readonly title: Words;
    readonly message: readonly Words[];
    readonly confirm: Words;
}

/** The question for an action on `dashboard`, which `others` people see now (null: not counted). */
export function dashboardQuestion(
    action: DashboardAction,
    dashboard: Pick<DashboardSummary, 'status' | 'spaceId'>,
    space: string,
    others: number | null,
): DashboardQuestion {
    if (action === 'publish') {
        return {
            title: webDashboards('publish.title'),
            message: [
                dashboard.spaceId === null
                    ? webDashboards('publish.alone')
                    : webDashboards('publish.everyone', { space }),
            ],
            confirm: PUBLISH,
        };
    }
    const lose =
        others === null
            ? webDashboards('move.lose-unknown', { space })
            : others > 0
              ? dashboards('move.lose', { count: others, space })
              : dashboard.status === 'draft'
                ? webDashboards('move.lose-draft')
                : webDashboards('move.lose-nobody');
    if (action === 'unshare') {
        return {
            title: webDashboards('move.unshare-title', { space }),
            message: [lose, dashboards('move.unshare-after')],
            confirm: webDashboards('move.unshare'),
        };
    }
    return {
        title: webDashboards('move.draft-title'),
        message: [
            lose,
            dashboard.spaceId === null
                ? webDashboards('move.draft-after-personal')
                : webDashboards('move.draft-after', { space }),
        ],
        confirm: webDashboards('menu.draft'),
    };
}

/** What a toast says once an action went through. */
export const DASHBOARD_DONE: Readonly<Record<DashboardAction, Words>> = {
    publish: webDashboards('page.published'),
    draft: webDashboards('move.drafted'),
    unshare: webDashboards('move.unshared'),
};

/** Someone changed the dashboard since it was read. */
export const DASHBOARD_CHANGED = webDashboards('move.conflict');

/** Why an action didn't go through, by its code alone, never the server's text. */
export function dashboardActionError(error: Pick<DashboardSourceError, 'kind' | 'code'>): Words {
    if (error.kind === 'offline') {
        return dashboards('move.offline');
    }
    if (error.code === DASHBOARD_ROUTE_CODES.conflict) {
        return DASHBOARD_CHANGED;
    }
    // A server without the route isn't one without dashboards.
    return error.code === null || error.code === DASHBOARD_ROUTE_CODES.flagsUnavailable
        ? webDashboards('move.error')
        : ROUTE_COPY[error.code];
}
