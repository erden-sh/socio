import type { GuideId } from '@socio/shared/onboarding';
import { isAdmin, isOperator } from '@socio/shared/roles';

import { canUse } from '../derive';
import type { ClientModule, ModuleAccessContext } from '../types';

/**
 * A step of a guide. Its title and text are `onboarding.tour`'s
 * `steps.<id>.title` and `.text`, and a guide's are `onboarding`'s
 * `guides.<id>.title` and `.description`: the guides and the tour put them
 * in words where they show them.
 */
export interface GuideStep {
    id: StepId;
    article: string;
    target?: string;
    path?: string;
    /** Only display guidance for a feature this person can actually use. */
    module?: string;
}
export interface Guide {
    id: GuideId;
    steps: GuideStep[];
}
/** Every step's id, which names its words (`onboarding.tour`'s `steps.<id>`). */
export type StepId =
    | 'welcome'
    | 'choose-socio'
    | 'first-conversation'
    | 'privacy'
    | 'spaces'
    | 'create-page'
    | 'edit-page'
    | 'page-conversation'
    | 'approvals'
    | 'read-more'
    | 'goals'
    | 'schedules'
    | 'scheduled-approvals'
    | 'board'
    | 'report'
    | 'follow'
    | 'admin-socios'
    | 'service-accounts'
    | 'admin-connections'
    | 'admin-settings'
    | 'learning'
    | 'deployment'
    | 'secrets'
    | 'upgrades'
    | 'backups'
    | 'storage';
const step = (id: StepId, article: string, rest: Partial<GuideStep> = {}): GuideStep => ({
    id,
    article: '/docs/' + article,
    ...rest,
});

/** Authored product guidance only: no user content becomes popover HTML. */
export function availableGuides(context: ModuleAccessContext, modules: readonly ClientModule[]): Guide[] {
    const { workspace, configured } = context;
    const socio = workspace.dots.find((d) => !d.archivedAt);
    const space = workspace.spaces[0];
    const spacesPath = space ? `/spaces/${encodeURIComponent(space.id)}` : '/spaces';
    const guides: Guide[] = [
        {
            id: 'getting-started',
            steps: [
                step('welcome', 'getting-started', { path: '/', target: '[data-tour="home"]' }),
                ...(socio
                    ? [step('choose-socio', 'socios', { path: '/', target: '[data-tour="socios"]', module: 'chat' })]
                    : []),
                ...(socio && configured
                    ? [
                          step('first-conversation', 'chats', {
                              path: `/dots/${encodeURIComponent(socio.id)}/new`,
                              target: '[data-tour="new-chat-composer"]',
                              module: 'chat',
                          }),
                      ]
                    : []),
                step('privacy', 'privacy', { path: '/', target: '[data-tour="socios"]' }),
                step('spaces', 'spaces', {
                    path: spacesPath,
                    target: '[data-tour="space-library"]',
                    module: 'spaces',
                }),
                step('create-page', 'pages', {
                    path: spacesPath,
                    target: '[data-tour="new-page"]',
                    module: 'spaces',
                }),
                step('edit-page', 'pages', { target: '[data-tour="page-document"]', module: 'spaces' }),
                step('page-conversation', 'page-conversations', {
                    target: '[data-tour="page-conversation"]',
                    module: 'spaces',
                }),
                step('approvals', 'approvals', {
                    path: '/approvals',
                    target: '[data-tour="approval-requests"]',
                    module: 'approvals',
                }),
                step('read-more', 'getting-started', { path: '/', target: '[data-tour="help"]' }),
            ],
        },
        {
            id: 'goals-schedules',
            steps: [
                step('goals', 'goals', {
                    path: '/schedules',
                    target: '[data-slot="goal-list"]',
                    module: 'schedules',
                }),
                step('schedules', 'schedules', {
                    path: '/schedules',
                    target: '[data-tour="schedules-card"]',
                    module: 'schedules',
                }),
                step('scheduled-approvals', 'approvals', {
                    path: '/approvals',
                    target: '[data-tour="approval-requests"]',
                    module: 'approvals',
                }),
            ],
        },
        {
            id: 'improvements',
            steps: [
                step('board', 'improvements', {
                    path: '/issues',
                    target: '[data-tour="issue-views"]',
                    module: 'issues',
                }),
                step('report', 'improvements', {
                    path: '/issues',
                    target: '[data-tour="issue-create"]',
                    module: 'issues',
                }),
                step('follow', 'improvements', {
                    path: '/issues',
                    target: '[data-slot="issue-card"]',
                    module: 'issues',
                }),
            ],
        },
    ];
    if (isAdmin(workspace.user)) {
        guides.push({
            id: 'administration',
            steps: [
                step('admin-socios', 'admin/socios', {
                    path: '/admin/dots',
                    target: '[data-slot="admin-dots"]',
                    module: 'dots',
                }),
                step('service-accounts', 'admin/service-accounts', {
                    path: '/settings/people?tab=service-accounts',
                    target: '[data-slot="service-accounts"]',
                }),
                step('admin-connections', 'admin/connected-agents', {
                    path: '/settings/connected-agents',
                    target: '[data-slot="connected-agents"]',
                }),
                step('admin-settings', 'admin/settings', {
                    path: '/settings/workspace',
                    target: '[data-slot="workspace-permissions"]',
                }),
                step('learning', 'admin/learning', {
                    path: '/learning',
                    target: '[data-slot="learning-page"]',
                    module: 'learning',
                }),
            ],
        });
    }
    if (isOperator(workspace.user)) {
        guides.push({
            id: 'operations',
            steps: [
                step('deployment', 'operate/deployment', {
                    path: '/settings/operator',
                    target: '[data-tour="workspace-view"]',
                    module: 'operator',
                }),
                step('secrets', 'operate/secrets', {
                    path: '/settings/operator',
                    target: '[data-tour="workspace-view"]',
                    module: 'operator',
                }),
                step('upgrades', 'operate/upgrades', {
                    path: '/settings/operator',
                    target: '[data-tour="workspace-view"]',
                    module: 'operator',
                }),
                step('backups', 'operate/backups', {
                    path: '/settings/operator',
                    target: '[data-tour="workspace-view"]',
                    module: 'operator',
                }),
                step('storage', 'operate/storage', {
                    path: '/settings/operator',
                    target: '[data-tour="workspace-view"]',
                    module: 'operator',
                }),
            ],
        });
    }
    return guides
        .map((guide) => ({
            ...guide,
            steps: guide.steps.filter((s) => !s.module || modules.some((m) => m.id === s.module && canUse(m, context))),
        }))
        .filter((g) => g.steps.length > 0 && (g.id !== 'goals-schedules' || configured));
}
