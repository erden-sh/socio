import type { AccountUsage, AccountUsageWindow } from '../contract.js';

/**
 * A ChatGPT plan's rate limits, as the Codex CLI reads them (pinned
 * `openai/codex` `rust-v0.166.0`): from the headers of every Codex backend
 * answer (`codex-api/src/rate_limits.rs`), and from the live read
 * `GET /backend-api/wham/usage` (`backend-client`, `rate_limit_status_url`).
 * Only numbers and fixed words are kept, never header text as such.
 *
 * Headers, per limit family (`codex` is the plan's own; others name a
 * further limit, such as a model's):
 *   x-<limit>-primary-used-percent, -window-minutes, -reset-at (epoch s)
 *   x-<limit>-secondary-used-percent, -window-minutes, -reset-at
 * and the plan's credits: x-codex-credits-has-credits, -unlimited, -balance.
 */

const FAMILY = /^x-([a-z0-9][a-z0-9-]{0,40}?)-(primary|secondary)-used-percent$/;
const MAX_WINDOWS = 8;

type HeaderReader = { get(name: string): string | null };

const number = (text: string | null | undefined) => {
    if (text === null || text === undefined || text.trim() === '') {
        return undefined;
    }
    const value = Number(text);
    return Number.isFinite(value) ? value : undefined;
};
const iso = (ms: number) => new Date(ms).toISOString();
/** Epoch seconds within a sane range, as an ISO time. */
const fromSeconds = (seconds: number | undefined) =>
    seconds !== undefined && seconds > 0 && seconds < 1e11 ? iso(seconds * 1000) : undefined;
const fraction = (percent: number) => Math.round(Math.min(Math.max(percent, 0), 100) * 100) / 10_000;
const flag = (text: string | null) => (text === null ? undefined : /^(true|1)$/i.test(text.trim()));

const window = (
    kind: string,
    percent: number | undefined,
    minutes: number | undefined,
    resetsAt: string | undefined,
): AccountUsageWindow | undefined =>
    percent === undefined
        ? undefined
        : {
              kind,
              usedFraction: fraction(percent),
              ...(minutes !== undefined && minutes > 0 && minutes < 1e7 ? { windowMinutes: Math.round(minutes) } : {}),
              ...(resetsAt ? { resetsAt } : {}),
          };

const statusOf = (windows: AccountUsageWindow[], limited = false): AccountUsage['status'] =>
    limited || windows.some((entry) => entry.usedFraction >= 1) ? 'limited' : 'ok';

/** The reading in a Codex backend answer's headers, or undefined when it carries none. */
export function usageFromHeaders(headers: HeaderReader & { keys(): Iterable<string> }, now: number) {
    const windows: AccountUsageWindow[] = [];
    const names = [...headers.keys()].map((name) => name.toLowerCase()).sort();
    for (const name of names) {
        const match = FAMILY.exec(name);
        if (!match || windows.length >= MAX_WINDOWS) {
            continue;
        }
        const [, family, which] = match;
        const prefix = `x-${family}-${which}`;
        const entry = window(
            family === 'codex' ? which! : `${family}/${which}`,
            number(headers.get(name)),
            number(headers.get(`${prefix}-window-minutes`)),
            fromSeconds(number(headers.get(`${prefix}-reset-at`))),
        );
        if (entry) {
            windows.push(entry);
        }
    }
    const hasCredits = flag(headers.get('x-codex-credits-has-credits'));
    const unlimited = flag(headers.get('x-codex-credits-unlimited'));
    const balance = number(headers.get('x-codex-credits-balance'));
    if (!windows.length && hasCredits === undefined) {
        return undefined;
    }
    return {
        observedAt: iso(now),
        status: statusOf(windows),
        windows: windows.sort(byKind),
        ...(hasCredits !== undefined
            ? {
                  credits: {
                      hasCredits,
                      unlimited: !!unlimited,
                      ...(balance !== undefined ? { balance: String(balance) } : {}),
                  },
              }
            : {}),
        source: 'response',
    } satisfies AccountUsage;
}

const byKind = (x: AccountUsageWindow, y: AccountUsageWindow) =>
    rank(x.kind) - rank(y.kind) || (x.kind < y.kind ? -1 : x.kind > y.kind ? 1 : 0);
const rank = (kind: string) => (kind === 'primary' ? 0 : kind === 'secondary' ? 1 : 2);

const record = (value: unknown) =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

/** One `RateLimitWindowSnapshot` of the live read. */
const snapshot = (kind: string, value: unknown) => {
    const found = record(value);
    if (!found) {
        return undefined;
    }
    const seconds = num(found.limit_window_seconds);
    return window(
        kind,
        num(found.used_percent),
        seconds !== undefined ? seconds / 60 : undefined,
        fromSeconds(num(found.reset_at)),
    );
};

const WORD = /^[A-Za-z0-9_-]{1,40}$/;

/**
 * The live read's answer (`RateLimitStatusPayload`: `rate_limit` with
 * `primary_window` and `secondary_window`, `credits`, and
 * `additional_rate_limits`), or undefined when it has no reading.
 */
export function usageFromStatus(body: unknown, now: number): AccountUsage | undefined {
    const payload = record(body);
    if (!payload) {
        return undefined;
    }
    const windows: AccountUsageWindow[] = [];
    const limits = record(payload.rate_limit);
    for (const which of ['primary', 'secondary'] as const) {
        const entry = snapshot(which, limits?.[`${which}_window`]);
        if (entry) {
            windows.push(entry);
        }
    }
    const extra = Array.isArray(payload.additional_rate_limits) ? payload.additional_rate_limits : [];
    for (const item of extra) {
        const found = record(item);
        const name = found?.limit_name ?? found?.metered_feature;
        const details = record(found?.rate_limit);
        if (typeof name !== 'string' || !WORD.test(name) || !details) {
            continue;
        }
        for (const which of ['primary', 'secondary'] as const) {
            const entry = windows.length < MAX_WINDOWS && snapshot(`${name}/${which}`, details[`${which}_window`]);
            if (entry) {
                windows.push(entry);
            }
        }
    }
    const credits = record(payload.credits);
    const hasCredits = typeof credits?.has_credits === 'boolean' ? credits.has_credits : undefined;
    if (!windows.length && hasCredits === undefined) {
        return undefined;
    }
    const balance = credits?.balance;
    return {
        observedAt: iso(now),
        status: statusOf(windows, limits?.limit_reached === true || limits?.allowed === false),
        windows: windows.sort(byKind),
        ...(hasCredits !== undefined
            ? {
                  credits: {
                      hasCredits,
                      unlimited: credits?.unlimited === true,
                      ...((typeof balance === 'string' && /^-?\d{1,12}(\.\d{1,6})?$/.test(balance)) ||
                      typeof balance === 'number'
                          ? { balance: String(balance) }
                          : {}),
                  },
              }
            : {}),
        source: 'live',
    };
}
