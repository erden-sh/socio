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
