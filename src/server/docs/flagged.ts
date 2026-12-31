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

/** The guides that the app, its tools or an agent's instructions name themselves: hidden, one would still be told of. */
export const NAMED_GUIDES: readonly string[] = [
    ...['/docs', '/docs/admin', '/docs/operate'],
    ...['/docs/getting-started', '/docs/dashboards', '/docs/admin/plugins'],
    ...['/docs/data-for-agents', '/docs/data-for-agents-short', '/docs/dashboards-for-agents'],
];
