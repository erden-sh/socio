export const LOCK_HELPERS: [string, string[]][];
export function acquireLock(
    file: string,
    options?: { onWait?: () => void; timeoutMs?: number; helpers?: [string, string[]][] },
): Promise<{ release: () => Promise<void>; lost: Promise<unknown> }>;
