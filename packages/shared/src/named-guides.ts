/**
 * The guides that the app, its tours, its tools or an agent's instructions name themselves: hidden, one would still
 * be told of, so none of them may need a flag (`docs/flagged.ts` in the server). Tests find them in the code: the
 * phone app's in its own, everything else in `docs-named.test.ts`.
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
