import type { BrokerConnection } from '../net/factory/waiting';

// The factory app's connection to the broker (https://factory.erden.sh, behind Cloudflare Access).
// Access is a stopgap for the owner only (memos/FACTORY-MOBILE-APP.md): the target is Socio accounts,
// then the Socio server's factory plugin, with each machine's broker connecting out to it. Until the
// stopgap's sign-in is decided and built there is no connection, and the screens say so.

export function currentConnection(): BrokerConnection | null {
    return null;
}
