import { createContext, useContext } from 'react';

import type { BrokerConnection } from '../net/factory/waiting';

// The factory app's connection to the broker (https://factory.erden.sh, behind Cloudflare Access).
// Access is a stopgap for the owner only (memos/FACTORY-MOBILE-APP.md): the target is Socio accounts,
// then the Socio server's factory plugin, with each machine's broker connecting out to it. The gate
// (sign-in.tsx) provides the connection once the person is through Access and paired; every screen
// below it reads it here, and never renders without one.

const Connection = createContext<BrokerConnection | null>(null);

export const ConnectionProvider = Connection.Provider;

export function useConnection(): BrokerConnection | null {
    return useContext(Connection);
}
