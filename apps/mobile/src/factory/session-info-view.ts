import type { MenuAction } from '../chat/long-press';
import type { AccountsList } from '../net/factory/accounts';
import type { WaitingList } from '../net/factory/waiting';
import type { WorkTask } from '../net/factory/work';

import { windowLine } from './accounts-view';
import { taskStateWord } from './sessions-view';
import { ago } from './waiting-view';

// What a task's info sheet says (board S3), without React Native, so Node tests hold it. It shows only
// what the broker records: the task's state (in the Sessions list's words), kind, account, profile, turns and last activity, and the
// account's own usage windows. The board's machine, pull request and this session's share of the
// window have no record behind them yet, so they are left out rather than guessed.

export interface InfoRow {
    readonly label: string;
    readonly value: string;
}

export interface SessionInfo {
    readonly title: string;
    readonly subtitle: string;
    readonly rows: readonly InfoRow[];
    /** "Usage of Claude main", or null when the task has no account. */
    readonly usageTitle: string | null;
    /** One line per window of the account: "5-hour: 42% · resets in 20 min". */
    readonly usage: readonly string[];
    /** Stop shows while the broker says the task is open, as in the chat's ⋯ menu. */
    readonly canStop: boolean;
}

/** The account's windows: from the accounts list (with resets) when it names the account, else the task's own reading. */
function usageLines(task: WorkTask, accounts: AccountsList | null): readonly string[] {
    const account = task.account === null ? undefined : accounts?.accounts.find((a) => a.account === task.account);
    if (account !== undefined && accounts !== null) {
        return [
            windowLine('5-hour', account.pct5h, account.resets5h, accounts.now),
            windowLine('Weekly', account.pct7d, account.resets7d, accounts.now),
        ];
    }
    if (task.pct5h === null && task.pct7d === null) {
        return [];
    }
    return [windowLine('5-hour', task.pct5h, null, 0), windowLine('Weekly', task.pct7d, null, 0)];
}

export function sessionInfo(
    task: WorkTask,
    accounts: AccountsList | null,
    waiting: WaitingList | null,
    now: number,
): SessionInfo {
    const rows: InfoRow[] = [{ label: 'State', value: taskStateWord(task, waiting) }];
    if (task.kind !== null) {
        rows.push({ label: 'Kind', value: task.kind });
    }
    rows.push(
        { label: 'Account', value: task.account ?? 'Not known' },
        { label: 'Profile', value: task.label },
        { label: 'Turns', value: String(task.turns) },
    );
    const usage = task.account === null ? [] : usageLines(task, accounts);
    return {
        title: task.goal,
        subtitle: `Last activity ${ago(task.updated, now)}`,
        rows,
        usageTitle: usage.length === 0 ? null : `Usage of ${task.account ?? ''}`,
        usage,
        canStop: task.open,
    };
}

export const SESSION_GONE = "This task isn't in the factory's list anymore.";
export const STOP_SESSION_QUESTION = 'Stop this session?';
export const STOP_SESSION: MenuAction = { name: 'stop', label: 'Stop', destructive: true };
