import { createContext, useContext } from 'react';

import type { BrokerConnection } from '../net/factory/waiting';

// The factory app's connection to the brokers: the open workspace's Factory plugin, which each machine's broker
// connects out to (plugin-connection.tsx), or the dev fixture's (app.tsx). Every screen below it reads it here,
// and never renders without one.

const Connection = createContext<BrokerConnection | null>(null);

export const ConnectionProvider = Connection.Provider;

export function useConnection(): BrokerConnection | null {
    return useContext(Connection);
}
