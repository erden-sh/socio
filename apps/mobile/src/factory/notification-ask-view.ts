import type { WaitingList } from '../net/factory/waiting';
import type { WorkList } from '../net/factory/work';
import type { AskDecision } from '../push/permission-ask';

import { inboxSections } from './inbox-view';
import { taskEnded } from './sessions-view';

/**
 * The notification ask's explanation (src/screens/notification-ask.tsx' sheet): what the person gets
 * from allowing it, in the Factory app's words. English, as the Factory app's other screens.
 */
export const FACTORY_ASK_COPY = {
    title: 'Know when an agent needs you',
    body: 'Factory tells you when a session waits for your approval or an answer, so work doesn’t stall while you’re away.',
    allow: 'Allow notifications',
    notNow: 'Not now',
} as const;

/** The tasks that have ended (done, failed, canceled), from the work list, as the Inbox reads them. */
export function endedTasks(work: Pick<WorkList, 'tasks'>): ReadonlySet<string> {
    return new Set(work.tasks.filter((task) => taskEnded(task.state)).map((task) => task.id));
}

/**
 * Whether anything the person can act on waits on them, as the Inbox's Needs you has it: a running
 * task's question or approval, a session's request, or a session needing them. Finished work, and
 * the open asks of a task that has ended, don't count.
 */
export function waitsOnYou(list: WaitingList, ended: ReadonlySet<string>): boolean {
    const sections = inboxSections(list, ended);
    return sections.needsYou.length > 0 || sections.sessionApprovals.length > 0 || sections.sessions.length > 0;
}

/**
 * Whether a decision settles the trigger for this run: it asked, or the answer won't change while the
 * app runs (granted, denied, Not now, a build without push, the launch that made the store). In the
 * background, before the permission is known, or while another explanation shows, it asks again later.
 */
export function askSettled(decision: AskDecision): boolean {
    return decision.kind === 'ask' || !['background', 'unknown', 'showing'].includes(decision.reason);
}

/**
 * The trigger's run: `poke(waiting)` on every change that could let it ask (the lists, the app back
 * in the foreground, the permission read). It asks while something waits, one request at a time,
 * until a decision settles it.
 */
export function createAskTrigger(ask: () => Promise<AskDecision>) {
    let settled = false;
    let pending = false;
    return {
        poke(waiting: boolean): void {
            if (!waiting || settled || pending) {
                return;
            }
            pending = true;
            void ask()
                .then((decision) => {
                    settled = askSettled(decision);
                })
                .catch(() => {})
                .finally(() => {
                    pending = false;
                });
        },
        get settled() {
            return settled;
        },
    };
}
