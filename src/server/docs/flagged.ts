import type { FlagKey } from '@socio/shared/flags';

/**
 * The guides that need a feature flag, by URL. For a reader without it such a guide is missing everywhere, as if it
 * weren't written: navigation, search, Markdown, `llms.txt`, what agents list, and its address. A guide everyone
 * sees can't link to one. A line goes away when its feature is released.
 */
export const FLAGGED_GUIDES: Readonly<Record<string, FlagKey>> = {
    '/docs/metrics': 'metrics',
    '/docs/metric-figures': 'metrics',
};

/**
 * The guides that the app, its tours, its tools or an agent's instructions name themselves: hidden, one would still
 * be told of. A test finds them in the code.
 */
export const NAMED_GUIDES: readonly string[] = [
    ...['/docs', '/docs/admin', '/docs/operate'],
    ...['/docs/getting-started', '/docs/dashboards', '/docs/admin/plugins'],
    ...['/docs/approvals', '/docs/chats', '/docs/goals', '/docs/improvements', '/docs/page-conversations'],
    ...['/docs/pages', '/docs/privacy', '/docs/schedules', '/docs/socios', '/docs/spaces'],
    ...['/docs/admin/connected-agents', '/docs/admin/learning', '/docs/admin/service-accounts'],
    ...['/docs/admin/settings', '/docs/admin/socios'],
    ...['/docs/operate/backups', '/docs/operate/deployment', '/docs/operate/secrets'],
    ...['/docs/operate/storage', '/docs/operate/upgrades'],
    ...['/docs/data-for-agents', '/docs/data-for-agents-short', '/docs/dashboards-for-agents'],
];
