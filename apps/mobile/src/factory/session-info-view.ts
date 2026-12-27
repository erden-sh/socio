import type { MenuAction } from '../chat/long-press';
import type { AccountsList } from '../net/factory/accounts';
import type { FactorySession } from '../net/factory/sessions';
import type { WaitingList } from '../net/factory/waiting';
import type { WorkTask } from '../net/factory/work';

import { windowLine } from './accounts-view';
import { NO_PROFILE_NAME, profileName } from './profile-words';
import { answerWhere, sessionWaitReason, WAITING_FOR } from './session-wait-view';
import { sessionRows, taskStateWord } from './sessions-view';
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
        { label: 'Profile', value: profileName(task.label) ?? NO_PROFILE_NAME },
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

/**
 * An interactive session's info (S3, from its screen's title): what `/api/sessions` says of it, its
 * state, account and profile, whether the phone can reply, and its account's windows. The broker can't
 * stop or move an interactive session, so there is no Stop.
 */
export function liveSessionInfo(
    session: FactorySession,
    accounts: AccountsList | null,
    now: number,
    waiting: WaitingList | null = null,
): SessionInfo {
    // Its state as its Sessions row says it, the waiting list's requests included (socio-222), and what it waits for.
    const row = sessionRows(null, [session], waiting)[0];
    const state = row?.state ?? 'Unknown';
    const reason = row?.group === 'attention' ? sessionWaitReason(session, waiting) : null;
    const where = row?.group === 'attention' ? answerWhere(session) : null;
    const rows: InfoRow[] = [
        { label: 'State', value: state },
        ...(reason === null ? [] : [{ label: WAITING_FOR, value: reason }]),
        ...(where === null ? [] : [{ label: 'Answer', value: where }]),
        { label: 'Account', value: session.account ?? 'Not known' },
        { label: 'Profile', value: profileName(session.label) ?? NO_PROFILE_NAME },
        { label: 'Replies from this phone', value: session.reply ? 'Yes' : 'No' },
    ];
    const account =
        session.account === null ? undefined : accounts?.accounts.find((a) => a.account === session.account);
    const usage =
        account === undefined || accounts === null
            ? []
            : [
                  windowLine('5-hour', account.pct5h, account.resets5h, accounts.now),
                  windowLine('Weekly', account.pct7d, account.resets7d, accounts.now),
              ];
    return {
        title: session.name,
        subtitle: session.since === null ? state : `${state} · ${ago(session.since, now)}`,
        rows,
        usageTitle: usage.length === 0 ? null : `Usage of ${session.account ?? ''}`,
        usage,
        canStop: false,
    };
}

export const LIVE_SESSION_GONE = 'This session has ended.';
