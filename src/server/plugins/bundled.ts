import type { BundledPlugin } from './bundle-types.js';
import { socialStrategyBundle } from './planner/bundle.js';

export type { BundledPlugin, PluginContext, PluginToolCall, PluginToolDefinition } from './bundle-types.js';

/**
 * Plugins whose code ships in this build, by id. No prototype, so a plugin
 * id such as `constructor` from a catalog file is never taken for one.
 */
export const bundledPlugins: Record<string, BundledPlugin> = Object.assign(Object.create(null) as object, {
    'social-strategy': socialStrategyBundle,
});
