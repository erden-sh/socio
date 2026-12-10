import type { ResourceState } from '../net/factory/resource';
import type { SessionsList } from '../net/factory/sessions';
import type { BrokerConnection } from '../net/factory/waiting';

import { useFactoryResource } from './use-resource';

export type SessionsState = ResourceState<SessionsList>;

/** The owner's interactive sessions, read while shown, every minute and on the sessions' signals. */
export function useSessions(connection: BrokerConnection | null) {
    return useFactoryResource(connection, 'sessions');
}
