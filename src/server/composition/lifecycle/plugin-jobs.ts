/**
 * Plugin job health's boot step (socio-157): the admins' notices about
 * plugins' failing or stale jobs, bound once the notices are built. The
 * check itself runs on the leader's plugins tick.
 */
import { Context } from 'effect';

import type { AppEdge } from '../../main.js';
import { AdminNotices } from '../app/notices.js';
import { LegacyPlugins } from '../plugins.js';

export function startPluginJobs(edge: AppEdge) {
    const notices = Context.get(edge.services, AdminNotices);
    const plugins = Context.get(edge.services, LegacyPlugins);
    plugins.jobs.useNotices(async (notice) => {
        const platform = {
            trigger: 'plugin_job',
            title: notice.title,
            message: notice.message,
            words: notice.words,
            path: notice.path,
        };
        if (!notices.deliverToAdmins) {
            // Without the delivery count (a platform that offers none), handed over counts as reached.
            await notices.notifyAdmins(platform);
            return { sent: 1, failed: 0, reached: 1 };
        }
        return notices.deliverToAdmins(platform);
    });
}

/** The step, as lifecycle/index.ts runs it. */
export const pluginJobsLifecycle = { start: startPluginJobs };
