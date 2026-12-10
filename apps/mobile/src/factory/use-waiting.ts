import { REFRESH_MS } from '../net/factory/factory-data';
import type { ResourceState } from '../net/factory/resource';
import type { BrokerConnection, WaitingList } from '../net/factory/waiting';

import { useFactoryResource } from './use-resource';

export { REFRESH_MS };

export type WaitingState = ResourceState<WaitingList>;

/** The broker's waiting list, read while shown, every minute, on its signals and when `refresh` is called. */
export function useWaiting(connection: BrokerConnection | null) {
    return useFactoryResource(connection, 'waiting');
}
