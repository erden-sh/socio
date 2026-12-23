import type { SqlConnection } from '../../src/data';

/**
 * A cache.db connection whose bounded-kind item reads (`disk.read`, the one
 * `SELECT json, seenAt FROM rows`) can be held: `hold()` makes the next ones
 * wait until its release, so a test can supersede or delete while a disk load
 * is still out. Everything else goes straight through.
 */
export function heldDiskReads(db: SqlConnection) {
    let gate: Promise<void> | null = null;
    let waiting = 0;
    const held = new Proxy(db, {
        get(target, property, receiver) {
            const value = Reflect.get(target, property, receiver) as unknown;
            if (property !== 'get' || typeof value !== 'function') {
                return typeof value === 'function' ? value.bind(target) : value;
            }
            return async (sql: string, ...rest: unknown[]) => {
                if (gate !== null && sql.startsWith('SELECT json, seenAt FROM rows')) {
                    waiting += 1;
                    await gate;
                }
                return (value as (...args: unknown[]) => unknown).call(target, sql, ...rest);
            };
        },
    });
    return {
        db: held,
        /** Disk item reads wait from now until the returned release. */
        hold(): () => void {
            let release = () => {};
            gate = new Promise<void>((resolve) => {
                release = () => {
                    gate = null;
                    resolve();
                };
            });
            return release;
        },
        /** How many item reads have waited on a hold. */
        waiting: () => waiting,
    };
}
