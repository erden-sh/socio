import type { WaitingList } from '../net/factory/waiting';

import { sessionsNeedingYou } from './inbox-view';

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

/** Whether anything waits on the person: a task's approval or question, a session's request, or a session needing them. */
export function waitsOnYou(list: Pick<WaitingList, 'items' | 'sessions' | 'sessionApprovals'>): boolean {
    return (
        list.items.some((item) => item.type !== 'result') ||
        list.sessionApprovals.length > 0 ||
        sessionsNeedingYou(list).length > 0
    );
}
