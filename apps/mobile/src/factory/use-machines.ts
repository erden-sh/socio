import type { MachinesAnswer } from '../net/factory/machines';
import type { ResourceState } from '../net/factory/resource';
import type { BrokerConnection } from '../net/factory/waiting';

import { useFactoryResource } from './use-resource';

export type MachinesState = ResourceState<MachinesAnswer>;

/**
 * The machines, from Factory Live's snapshot, every 30 s while `active` (`shown: false` without Live).
 * Live's snapshot is the broker's largest answer, so a tab passes its focus: it isn't read while
 * another tab shows.
 */
export function useMachines(connection: BrokerConnection | null, active = true) {
    return useFactoryResource(connection, 'machines', { active });
}
