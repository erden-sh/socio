/**
 * Plugins' step at start: the admins' notices the plugins tick sends when an
 * update the site file approves is installed, or held for a tap (socio-146).
 */
import { Context } from 'effect';

import type { AppEdge } from '../../main.js';
import { AdminNotices } from '../app/notices.js';
import { LegacyPlugins } from '../plugins.js';

/** Hands the plugins the admins' notices, on every runtime (the tick runs on the leader). */
export function wirePluginNotices(edge: AppEdge) {
    const notices = Context.get(edge.services, AdminNotices);
    Context.get(edge.services, LegacyPlugins).useAdminNotices((notice) => notices.notifyAdmins(notice));
}

/** Plugins' steps, as lifecycle/index.ts runs them. */
export const pluginsLifecycle = { wireNotices: wirePluginNotices };
