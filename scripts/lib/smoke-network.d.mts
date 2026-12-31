import type { BrowserContext } from 'playwright';

export const NETWORK_TROUBLE: RegExp;
export const START_CHECK: string;
export function loggedPath(url: string): string;

export class SmokeNetwork {
    constructor(now?: () => number);
    watch(context: Pick<BrowserContext, 'on'>): void;
    readonly trouble: ReadonlyArray<{ reason: string; text: string }>;
    readonly restarts: readonly string[];
    lines(all: boolean): string[];
}
