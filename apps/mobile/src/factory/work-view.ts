import type { WorkTask } from '../net/factory/work';

import { whoWords } from './profile-words';
import { ago } from './waiting-view';

// What the Work screen says about a task, without React Native, so Node tests hold it.

export const NO_WORK = 'No tasks yet.';

/** The task's state in plain words, with why it waits or is parked when the broker says. */
export function stateLine(task: WorkTask): string {
    const base = task.state.replaceAll('_', ' ');
    const reason = task.parkReason ?? task.waitReason;
    return reason === null ? base : `${base}: ${reason.replaceAll('_', ' ')}`;
}

/** "Work · Main": the account, then the profile's name (never a made-up label: profile-words.ts). */
export function whoLine(task: WorkTask): string {
    return whoWords(task.account, task.label);
}

/** A task row's meta line: who runs it and its last activity. Names only, never the task's id. */
export function workMetaLine(task: WorkTask, now: number): string {
    return [whoLine(task), ago(task.updated, now)].join(' · ');
}

/** "42% of 5 h": the account's usage, or null when the broker has no reading. */
export function usageLine(task: WorkTask): string | null {
    if (task.pct5h === null && task.pct7d === null) {
        return null;
    }
    return [task.pct5h === null ? null : `${task.pct5h}% of 5 h`, task.pct7d === null ? null : `${task.pct7d}% of week`]
        .filter((part) => part !== null)
        .join(' · ');
}

/** Open tasks first (newest activity first), then the finished ones, as the broker lists them. */
export function orderTasks(tasks: readonly WorkTask[]): readonly WorkTask[] {
    return [...tasks].sort((a, b) => Number(b.open) - Number(a.open) || b.updated - a.updated);
}

/** The reason a task can't be started, or null: a profile, one of its folders and a goal are needed. */
export function startProblem(profile: string | null, cwd: string | null, goal: string): string | null {
    if (profile === null) {
        return 'Pick an account profile.';
    }
    if (cwd === null) {
        return 'Pick a folder this profile has used.';
    }
    return goal.trim() === '' ? 'Say what the task is.' : null;
}
