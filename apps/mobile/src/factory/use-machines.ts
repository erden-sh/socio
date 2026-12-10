import type { MachinesAnswer } from '../net/factory/machines';
import type { ResourceState } from '../net/factory/resource';
import type { BrokerConnection } from '../net/factory/waiting';

import { useFactoryResource } from './use-resource';

export type MachinesState = ResourceState<MachinesAnswer>;

/** The machines, from Factory Live's snapshot, read while shown and every 30 s (`shown: false` without Live). */
export function useMachines(connection: BrokerConnection | null) {
    return useFactoryResource(connection, 'machines');
}
