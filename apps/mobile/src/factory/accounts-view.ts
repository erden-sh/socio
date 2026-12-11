import type { AccountsList, AccountUsage } from '../net/factory/accounts';
import type { WorkTask } from '../net/factory/work';

// What the Accounts screen says about the broker's usage, without React Native, so Node tests hold it.

export const NO_ACCOUNTS = 'No accounts are shown to this phone.';

/** "42%", or "unknown" when the broker has no reading. */
export function percent(value: number | null): string {
    return value === null ? 'unknown' : `${Math.round(value)}%`;
}

/** When something happens `seconds` (epoch) from the broker's clock `nowMs`: "soon", "in 20 min", "in 3 h". */
export function inWords(seconds: number, nowMs: number): string {
    const minutes = Math.round((seconds * 1000 - nowMs) / 60_000);
    if (minutes <= 0) {
        return 'soon';
    }
    return minutes < 90 ? `in ${minutes} min` : `in ${Math.round(minutes / 60)} h`;
}

/** "5-hour: 42% · resets in 20 min". */
export function windowLine(name: string, pct: number | null, resets: number | null, nowMs: number): string {
    const base = `${name}: ${percent(pct)}`;
    return pct === null || resets === null ? base : `${base} · resets ${inWords(resets, nowMs)}`;
}

/** The status in plain words, with the paid-usage warning when there is one. */
export function statusLine(account: AccountUsage): string {
    const status = account.status.replaceAll('_', ' ');
    return account.paidRisk ? `${status} · could cost extra` : status;
}

/** "claude · ok": the harness and the status, in words. */
export function accountMetaLine(account: AccountUsage): string {
    return `${account.harness} · ${statusLine(account)}`;
}

/** "Fix the login page parked: five hour limit, resumes in 20 min". `task` is its name (`displayName`), never its id. */
export function parkedLine(task: string, reason: string, until: number | null, nowMs: number): string {
    const why = reason.replaceAll('_', ' ');
    return until === null ? `${task} parked: ${why}` : `${task} parked: ${why}, resumes ${inWords(until, nowMs)}`;
}

/**
 * What a parked task's chat says (board X4): the broker's reason, and when it resumes when an account
 * holds it parked ("Parked: limit. It resumes in 47 min."). Null for a task that isn't parked. Moving it
 * to another account is the terminal's (`factory move`): the broker has no route for it.
 */
export function parkedNote(task: WorkTask | undefined, accounts: AccountsList | null): string | null {
    if (task?.state !== 'parked') {
        return null;
    }
    const entry = accounts?.accounts.flatMap((account) => account.parked).find((parked) => parked.task === task.id);
    // The task's own reason first, as the bar and the Sessions row say it.
    const reason = task.parkReason ?? entry?.reason ?? null;
    const why = reason === null || reason === '' ? '' : `: ${reason.replaceAll('_', ' ')}`;
    const until = entry?.until ?? null;
    const when = until === null || accounts === null ? '' : ` It resumes ${inWords(until, accounts.now)}.`;
    return `Parked${why}.${when}`;
}
