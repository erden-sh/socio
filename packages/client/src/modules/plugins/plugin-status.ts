import { useEffect, useRef } from 'react';

import type { InstalledRow } from './plugin-rows';

/**
 * How often a page asks again while a plugin's service is on its way up
 * (CB-422). The server has no push for a service's state: it asks the
 * runtime on each `GET /api/plugins`.
 */
export const PLUGIN_STATUS_POLL_MS = 3000;

/**
 * Whether a plugin's service is still on its way to where it was asked to
 * be: enabled and starting, or with fewer copies running than it asked
 * for. A failed one, a stopped one and a bundled one are settled.
 */
export function pluginSettling(plugin: Pick<InstalledRow, 'enabled' | 'mode' | 'state' | 'running' | 'replicas'>) {
    if (!plugin.enabled || plugin.mode === 'bundled' || plugin.state === 'failed' || plugin.state === 'stopped') {
        return false;
    }
    return plugin.state === 'starting' || plugin.running < plugin.replicas;
}

/** Whether the tab is shown (a function: each call reads it afresh). */
const tabShown = () => document.visibilityState !== 'hidden';

/**
 * Calls `poll` every few seconds while `settling` is true and the tab is
 * shown; at once when the tab is shown again. It stops once nothing is
 * settling. What is on screen stays while it asks.
 */
export function usePluginStatusPoll(settling: boolean, poll: () => unknown) {
    const latest = useRef(poll);
    useEffect(() => {
        latest.current = poll;
    });
    useEffect(() => {
        if (!settling) {
            return;
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        let active = true;
        let asking = false;
        const tick = async () => {
            timer = undefined;
            if (!tabShown()) {
                return;
            }
            asking = true;
            try {
                await latest.current();
            } finally {
                asking = false;
                if (active && !timer && tabShown()) {
                    timer = setTimeout(() => void tick(), PLUGIN_STATUS_POLL_MS);
                }
            }
        };
        const schedule = () => {
            if (!timer) {
                timer = setTimeout(() => void tick(), PLUGIN_STATUS_POLL_MS);
            }
        };
        // Hidden: the next tick finds it so and stops; shown again: ask now.
        const visibility = () => {
            if (!tabShown() || timer || asking) {
                return;
            }
            void tick();
        };
        schedule();
        document.addEventListener('visibilitychange', visibility);
        return () => {
            active = false;
            clearTimeout(timer);
            document.removeEventListener('visibilitychange', visibility);
        };
    }, [settling]);
}
