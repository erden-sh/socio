import type { ResourceState } from '../net/factory/resource';
import type { BrokerConnection } from '../net/factory/waiting';
import type { WorkList } from '../net/factory/work';

import { useFactoryResource } from './use-resource';

export type WorkState = ResourceState<WorkList>;

/** The broker's work list, read while shown, every minute, on its signals and when `refresh` is called. */
export function useWork(connection: BrokerConnection) {
    return useFactoryResource(connection, 'work');
}
