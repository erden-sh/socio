import type { AccountsList } from '../net/factory/accounts';
import type { ResourceState } from '../net/factory/resource';
import type { BrokerConnection } from '../net/factory/waiting';

import { useFactoryResource } from './use-resource';

export type AccountsState = ResourceState<AccountsList>;

/** The broker's accounts, read while shown, every minute, on its signals and when `refresh` is called. */
export function useAccounts(connection: BrokerConnection) {
    return useFactoryResource(connection, 'accounts');
}
