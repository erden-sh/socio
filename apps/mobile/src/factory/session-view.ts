// What the sign-in says and decides, without React Native, so Node tests hold it.
// Signing in to the factory has two steps: Cloudflare Access (the web view shows its page until the
// person is through), then the broker's own pairing (a token from `factory broker pair`, once).

export const BROKER_HOST = 'factory.erden.sh';
export const BROKER_ORIGIN = `https://${BROKER_HOST}`;

/** Where the sign-in stands. */
export type SessionState =
    | { readonly kind: 'checking' }
    /** The web view shows Cloudflare Access's login page. */
    | { readonly kind: 'access' }
    /** Through Access; the broker wants its pairing token. */
    | { readonly kind: 'pair' }
    | { readonly kind: 'ready' }
    | { readonly kind: 'failed'; readonly message: string };

/** Whether `url` is the broker's own page (not Access's login, which lives on another host). */
export function onBrokerHost(url: string): boolean {
    try {
        return new URL(url).host === BROKER_HOST;
    } catch {
        return false;
    }
}

/** What the probe of `/api/waiting` says about the sign-in: 200 ready, 401 pair, else a failure. */
export function stateAfterProbe(status: number): SessionState {
    if (status === 200) {
        return { kind: 'ready' };
    }
    if (status === 401) {
        return { kind: 'pair' };
    }
    return { kind: 'failed', message: `The factory answered ${status}.` };
}

/**
 * The pairing token in what the person pasted: the bare token, or the whole link `factory broker pair`
 * prints (`…/#token=…`). Null when there is none.
 */
export function pairingToken(input: string): string | null {
    const text = input.trim();
    const linked = /[#?&]token=([^&\s]+)/.exec(text)?.[1];
    let token = text;
    if (linked !== undefined) {
        try {
            token = decodeURIComponent(linked);
        } catch {
            return null; // a malformed escape (`%2`): not a link this app can read
        }
    }
    return /^\S{8,}$/.test(token) ? token : null;
}
