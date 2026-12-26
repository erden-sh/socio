import type { BacklogAnswer } from '../net/factory/backlog';
import type { ResourceState } from '../net/factory/resource';
import type { BrokerConnection } from '../net/factory/waiting';

import { useFactoryResource } from './use-resource';

export type BacklogState = ResourceState<BacklogAnswer>;

/**
 * The factory's backlog, on the timer and a reconnect while `active` (`available: false` without the plugin's read).
 * It is read whole, every page of it, so a screen passes its focus: a Projects screen left mounted under another tab
 * or page reads nothing.
 */
export function useBacklog(connection: BrokerConnection | null, active = true) {
    return useFactoryResource(connection, 'backlog', { active });
}
