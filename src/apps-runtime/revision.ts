import { createHash } from 'node:crypto';

/**
 * A plugin task's revision (CB-370): a digest of what its container runs,
 * the image, the environment, the secrets and the mounts, so a task started
 * before a service update (a new image, or the same image with new settings)
 * never counts as one of the update's. The socket proxy computes it before it
 * removes `Env`, `Secrets` and `Configs` from a response (`SocioRevision`), so
 * the runtime compares revisions without ever seeing those values; on a
 * direct socket (development) the runtime computes it itself.
 */
export const REVISION_FIELD = 'SocioRevision';

/**
 * A plugin service's egress allow list as the socket proxy read it from the
 * service's `HTTPS_PROXY` before it removed `Env` (CB-28): only the hosts
 * the credentials' user name carries, never the user name or the password
 * themselves. The runtime announces it to the egress proxy (CB-443), which
 * still checks every CONNECT's MAC, so the list names nothing a plugin's
 * credentials don't.
 */
export const EGRESS_ALLOW_FIELD = 'SocioEgressAllow';

/** The fields the socket proxy adds to a `ContainerSpec` it answers with: never part of a spec sent back. */
export const PROXY_FIELDS: readonly string[] = [REVISION_FIELD, EGRESS_ALLOW_FIELD];

const sorted = (list: unknown) => (Array.isArray(list) ? list.map((item) => JSON.stringify(item)).sort() : []);

/** The revision of a Swarm `ContainerSpec`: its `SocioRevision` when the socket proxy set one. */
export function containerRevision(container: Record<string, unknown> | undefined): string | undefined {
    if (!container) {
        return undefined;
    }
    const given = container[REVISION_FIELD];
    if (typeof given === 'string') {
        return given;
    }
    return createHash('sha256')
        .update(
            JSON.stringify({
                image: typeof container.Image === 'string' ? container.Image : '',
                env: sorted(container.Env),
                secrets: sorted(container.Secrets),
                configs: sorted(container.Configs),
                mounts: sorted(container.Mounts),
            }),
        )
        .digest('hex');
}
