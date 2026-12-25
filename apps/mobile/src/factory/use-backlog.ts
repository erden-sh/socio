import type { BacklogAnswer } from '../net/factory/backlog';
import type { ResourceState } from '../net/factory/resource';
import type { BrokerConnection } from '../net/factory/waiting';

import { useFactoryResource } from './use-resource';

export type BacklogState = ResourceState<BacklogAnswer>;

/** The factory's backlog, read while shown, on the timer and a reconnect (`available: false` without the plugin's read). */
export function useBacklog(connection: BrokerConnection | null) {
    return useFactoryResource(connection, 'backlog');
}
