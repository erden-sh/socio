import { DASHBOARD_ROUTE_CODES, type DashboardReachUnknown, type DashboardSummary } from '@socio/shared/dashboards/api';
import type { Space } from '@socio/shared/types';

import type { LineAction } from '../chat/long-press';
import { dashboards, webDashboards, type Words } from '../i18n/words';
import { mayAct } from '../sync/dashboard-reader';
import type { DashboardAction, DashboardSourceError } from '../sync/dashboard-source';

import { ROUTE_COPY } from './dashboards';
import { byOldest } from './spaces';

// What a person may do to a dashboard on the phone, in words: its ⋯ menu
// (Return to draft, Unshare, Share to a Space), the question each action asks and what came of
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
    'dashboard-share': 'share',
};
/** The action a menu item names. */
export const menuAction = (name: string): DashboardAction | null => MENU[name] ?? null;

/** The Spaces a dashboard can be shared to: the ones the person edits, oldest first. */
export const editedSpaces = (spaces: readonly Space[]) =>
    spaces.filter((space) => space.access === 'editor').sort(byOldest);

/**
 * The ⋯ menu's items: only what the person may do, so none from a server that doesn't say. `shares`:
 * whether they edit a Space to share it to.
 */
export function dashboardMenu(dashboard: DashboardSummary, space: string, shares: boolean): LineAction[] {
    return [
        ...(mayAct(dashboard, 'draft') ? [{ name: 'dashboard-draft', label: webDashboards('menu.draft') }] : []),
        ...(mayAct(dashboard, 'unshare')
            ? [{ name: 'dashboard-unshare', label: webDashboards('menu.unshare', { space }) }]
            : []),
        ...(shares && mayAct(dashboard, 'share')
            ? [{ name: 'dashboard-share', label: webDashboards('menu.share') }]
            : []),
    ];
}

/** What an action asks before it goes: who gains or loses access, then where the dashboard goes. */
export interface DashboardQuestion {
    readonly title: Words;
    readonly message: readonly Words[];
    readonly confirm: Words;
}

/** Who sees a dashboard an action changed, but the person: null when that wasn't counted. */
export interface DashboardOthers {
    readonly others: number | null;
    /** How many of them can't read all its data, or why that can't be said. */
    readonly withoutData: number | DashboardReachUnknown;
}

/** The line on how many of them can't read all its data, if there is anything to say. */
function reachLines({ others, withoutData }: DashboardOthers, counted: (count: number) => Words): Words[] {
    if (typeof withoutData === 'number') {
        return withoutData > 0 ? [others === 1 ? webDashboards('publish.one-without-data') : counted(withoutData)] : [];
    }
    return [webDashboards(withoutData === 'no_access' ? 'reach.no-access' : 'reach.shared-area')];
}

/** The question for an action on `dashboard`, with who loses it, or will see it once published. */
export function dashboardQuestion(
    action: Exclude<DashboardAction, 'share'>,
    dashboard: Pick<DashboardSummary, 'status' | 'spaceId' | 'needsMetrics'>,
    space: string,
    who: DashboardOthers,
): DashboardQuestion {
    const { others } = who;
    if (action === 'publish') {
        return {
            title: webDashboards('publish.title'),
            message: [
                dashboard.spaceId === null
                    ? webDashboards('publish.alone')
                    : others === null
                      ? webDashboards('publish.everyone', { space })
                      : webDashboards('publish.count', { count: others, space }),
                ...reachLines(who, (count) => webDashboards('publish.without-data', { count })),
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
            message: [
                lose,
                dashboard.needsMetrics ? webDashboards('move.unshare-after-metrics') : dashboards('move.unshare-after'),
            ],
            confirm: webDashboards('move.unshare'),
        };
    }
    return {
        title: webDashboards('move.draft-title'),
        message: [
            lose,
            dashboard.needsMetrics
                ? webDashboards('move.draft-after-metrics')
                : dashboard.spaceId === null
                  ? webDashboards('move.draft-after-personal')
                  : webDashboards('move.draft-after', { space }),
        ],
        confirm: webDashboards('menu.draft'),
    };
}

/** Who gains access as a dashboard is shared to `space`, under the picker; `gain` undefined while counting. */
export function shareLines(draft: boolean, space: string, gain: DashboardOthers | null | undefined): Words[] {
    if (draft) {
        return [webDashboards('share.gain-draft', { space })];
    }
    if (gain === undefined) {
        return [COUNTING];
    }
    if (gain === null || gain.others === null) {
        return [webDashboards('share.gain-unknown', { space })];
    }
    if (gain.others === 0) {
        return [webDashboards('share.gain-nobody', { space })];
    }
    return [
        dashboards('share.gain', { count: gain.others, space }),
        ...reachLines(gain, (count) => webDashboards('share.without-data', { count })),
    ];
}

/** What a toast says once an action went through; a share names its Space (`share.shared`). */
export const DASHBOARD_DONE: Readonly<Record<Exclude<DashboardAction, 'share'>, Words>> = {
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
