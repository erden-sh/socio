/**
 * Tunnels for subscription sandboxes: a sandbox that runs Claude Code on its
 * user's own Claude subscription signs in and talks to Anthropic directly,
 * so the proxy opens HTTPS (CONNECT) tunnels for it instead of routing it
 * through the gateway. TLS stays end to end: the proxy sees only the host
 * and port, never the traffic, so no token passes through Socio.
 *
 * The policy is the credential's `tunnels` list, signed by Socio from the
 * user's or sandbox's network setting (closed by default). Anthropic's own
 * hosts are always allowed, as the sign-in and the model calls need them.
 * Port 443 only; the proxy also refuses names that resolve to private or
 * special addresses (`publicOnly`), so a tunnel never reaches the sandbox
 * networks, Socio's internal networks or the host's private and loopback
 * addresses. It can reach any public address on 443 a listed name resolves
 * to, which with `*` includes the deployment's own public endpoints (its
 * reverse proxy), as any internet client could.
 */

import { isIP } from 'node:net';

/** Always reachable from a subscription sandbox. */
export const ANTHROPIC_HOSTS = ['api.anthropic.com', 'claude.ai', 'platform.claude.com', 'console.anthropic.com'];

const NAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** `*`, `*.example.com` or `example.com`, lowercase; anything else is refused. */
export function isTunnelPattern(pattern: string) {
    if (pattern === '*') {
        return true;
    }
    const name = pattern.startsWith('*.') ? pattern.slice(2) : pattern;
    return name.length <= 253 && isIP(name) === 0 && NAME.test(name);
}

/**
 * Whether a CONNECT target (`host:port`, lowercase) is allowed by the
 * patterns. `*.example.com` matches names under it, not `example.com`
 * itself. Invalid patterns are ignored. IP literals never match a name.
 */
export function tunnelPolicy(patterns: readonly string[]): (target: string) => boolean {
    const rules = [...ANTHROPIC_HOSTS, ...patterns.map((pattern) => pattern.trim().toLowerCase())].filter(
        isTunnelPattern,
    );
    const any = rules.includes('*');
    const exact = new Set(rules.filter((rule) => !rule.startsWith('*')));
    const suffixes = rules.filter((rule) => rule.startsWith('*.')).map((rule) => rule.slice(1));
    return (target) => {
        const colon = target.lastIndexOf(':');
        const host = target.slice(0, colon);
        if (target.slice(colon + 1) !== '443' || isIP(host) !== 0 || !NAME.test(host)) {
            return false;
        }
        return any || exact.has(host) || suffixes.some((suffix) => host.endsWith(suffix));
    };
}
