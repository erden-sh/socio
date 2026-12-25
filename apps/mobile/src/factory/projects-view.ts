import type { Goal, Project, ProjectsAnswer } from '../net/factory/projects';
import type { WaitingList } from '../net/factory/waiting';
import type { WorkList, WorkTask } from '../net/factory/work';

import { sessionRows, WAITING_ON_YOU } from './sessions-view';

// What the Projects pages say (board P1–P4), without React Native, so Node tests hold it.
//
// Progress is honest or absent. A goal's tasks are read from the work list, which holds every open task
// but only the latest finished ones (BROKER.md), and a goal may hold tasks this phone may not see
// (`hidden_tasks`). So "6 of 8 tasks done" shows only when every one of the goal's tasks is in the work
// list; otherwise the goal says how many tasks it has and how many of those in view are in progress,
// with no bar. Only `done` counts as done: a failed or canceled task isn't. A broker that sends its own
// per-goal `done` and `total` (optional fields, coming) is taken as it is, since it sees every task.

export const NO_PROJECTS = 'No projects yet. They are added from the factory on a computer.';
export const PROJECTS_UNAVAILABLE = "This factory doesn't keep projects yet.";
export const PROJECT_GONE = "This project isn't in the factory's list anymore.";
export const GOAL_GONE = "This goal isn't in the factory's list anymore.";
export const NO_GOALS = 'No goals yet.';
export const NO_GOAL_TASKS = 'No tasks yet';

const words = (text: string) => text.replaceAll('_', ' ');
const capital = (text: string) => (text === '' ? text : text[0]!.toUpperCase() + text.slice(1));
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export interface GoalProgress {
    /** Every task the goal holds, the ones this phone may not see included. */
    readonly total: number;
    /** Done, when every task is in view; else null. */
    readonly done: number | null;
    /** Open tasks in view. */
    readonly inProgress: number;
    /** 0–100, only beside `done`. */
    readonly pct: number | null;
    readonly line: string;
}

/** The goal's tasks the work list holds, in the goal's order. */
export function goalTasks(goal: Goal, work: WorkList | null): readonly WorkTask[] {
    const byId = new Map((work?.tasks ?? []).map((task) => [task.id, task]));
    return goal.taskIds.flatMap((id) => {
        const task = byId.get(id);
        return task === undefined ? [] : [task];
    });
}

export function goalProgress(goal: Goal, work: WorkList | null): GoalProgress {
    const total = goal.taskIds.length + goal.hiddenTasks;
    const known = goalTasks(goal, work);
    const inProgress = known.filter((task) => task.open).length;
    // The broker's own count, when it sends one, is the whole truth: it sees every task.
    if (goal.counts !== null) {
        const counts = goal.counts;
        return counts.total === 0
            ? { total: 0, done: null, inProgress, pct: null, line: NO_GOAL_TASKS }
            : {
                  total: counts.total,
                  done: counts.done,
                  inProgress,
                  pct: Math.round((counts.done / counts.total) * 100),
                  line: `${counts.done} of ${plural(counts.total, 'task', 'tasks')} done`,
              };
    }
    if (total === 0) {
        return { total, done: null, inProgress, pct: null, line: NO_GOAL_TASKS };
    }
    if (known.length === total) {
        const done = known.filter((task) => task.state === 'done').length;
        return {
            total,
            done,
            inProgress,
            pct: Math.round((done / total) * 100),
            line: `${done} of ${plural(total, 'task', 'tasks')} done`,
        };
    }
    const tasks = plural(total, 'task', 'tasks');
    return {
        total,
        done: null,
        inProgress,
        pct: null,
        line: inProgress === 0 ? tasks : `${tasks} · ${inProgress} in progress`,
    };
}

/** How many of the goal's tasks the phone can't show here: finished long ago, or not shown to it. */
export function goalUnseen(goal: Goal, work: WorkList | null): number {
    return goal.taskIds.length + goal.hiddenTasks - goalTasks(goal, work).length;
}

export function unseenLine(count: number): string | null {
    return count === 0
        ? null
        : `${plural(count, 'task', 'tasks')} not shown here: finished a while ago, or not shared with this phone.`;
}

const GOAL_WORDS: Readonly<Record<string, string>> = {
    open: 'Not started',
    doing: 'In progress',
    done: 'Done',
    dropped: 'Dropped',
};

/** A goal's state in words; one this app doesn't know as the broker wrote it. */
export function goalStateWord(state: string): string {
    return GOAL_WORDS[state] ?? capital(words(state));
}

/** A project's state in words, or null for an active one (the usual case says nothing). */
export function projectStateWord(state: string): string | null {
    if (state === 'active') {
        return null;
    }
    return state === 'paused' ? 'Paused' : state === 'done' ? 'Done' : capital(words(state));
}

const GOAL_ORDER: Readonly<Record<string, number>> = { doing: 0, open: 1, done: 3, dropped: 4 };

/** Goals in progress first, then not started, then any state this app doesn't know, then done, then dropped. */
export function orderGoals(goals: readonly Goal[]): readonly Goal[] {
    return goals
        .map((goal, index) => ({ goal, index, rank: GOAL_ORDER[goal.state] ?? 2 }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map((entry) => entry.goal);
}

/** Every task the project's goals hold that the work list has, once each. */
export function projectTasks(project: Project, work: WorkList | null): readonly WorkTask[] {
    const seen = new Set<string>();
    return project.goals.flatMap((goal) =>
        goalTasks(goal, work).filter((task) => {
            if (seen.has(task.id)) {
                return false;
            }
            seen.add(task.id);
            return true;
        }),
    );
}

/** "2 goals · 1 working · 1 waiting on you", with the state when it isn't active. */
export function projectLine(project: Project, work: WorkList | null, waiting: WaitingList | null): string {
    const rows = sessionRows(projectTasks(project, work), [], waiting);
    const working = rows.filter((row) => row.tone === 'working').length;
    const asking = rows.filter((row) => row.state === WAITING_ON_YOU).length;
    const parts = [
        projectStateWord(project.state),
        project.goals.length === 0 ? 'No goals yet' : plural(project.goals.length, 'goal', 'goals'),
        working === 0 ? null : `${working} working`,
        asking === 0 ? null : `${asking} waiting on you`,
    ];
    return parts.filter((part): part is string => part !== null).join(' · ');
}

/** The projects, or null while they can't be shown (loading, or the route isn't there). */
export function shownProjects(answer: ProjectsAnswer | null): readonly Project[] | null {
    return answer === null || !answer.available ? null : answer.projects;
}

export function findProject(answer: ProjectsAnswer | null, id: string): Project | null {
    return shownProjects(answer)?.find((project) => project.id === id) ?? null;
}

export function findGoal(project: Project | null, id: string): Goal | null {
    return project?.goals.find((goal) => goal.id === id) ?? null;
}

/**
 * The goal a task works toward and its project (the chat's goal chip, board S2), or null when no goal the
 * phone sees holds it, or projects can't be shown. A task linked to several goals takes the first.
 */
export function goalOfTask(
    answer: ProjectsAnswer | null,
    task: string,
): { readonly project: Project; readonly goal: Goal } | null {
    for (const project of shownProjects(answer) ?? []) {
        const goal = project.goals.find((candidate) => candidate.taskIds.includes(task));
        if (goal !== undefined) {
            return { project, goal };
        }
    }
    return null;
}

/** The goal's tasks split for its page: open first, then finished, each in the goal's order. */
export function goalSections(
    goal: Goal,
    work: WorkList | null,
): {
    readonly toDo: readonly WorkTask[];
    readonly finished: readonly WorkTask[];
} {
    const tasks = goalTasks(goal, work);
    return { toDo: tasks.filter((task) => task.open), finished: tasks.filter((task) => !task.open) };
}

/** "Ship the sign-in screen · Web": where a task sits, for its page. */
export function taskPlace(goal: Goal, project: Project): string {
    return `${goal.title} · ${project.name}`;
}
