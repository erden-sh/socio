import type { BrokerConnection } from '../net/factory/waiting';

// The factory app's connection to the broker (https://factory.erden.sh, behind Cloudflare Access).
// How the phone gets through Access is the owner's open design point (memos/FACTORY-MOBILE-APP.md):
// an in-app web sign-in that keeps the `CF_Authorization` cookie, then the broker's own pairing.
// Until that is decided and built there is no connection, and the screens say so.

export function currentConnection(): BrokerConnection | null {
    return null;
}
