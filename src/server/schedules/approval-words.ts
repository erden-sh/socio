/**
 * The words of a schedule's and a goal's approval requests
 * (`@socio/shared/approval-words`): the values their English summary and
 * details are written from, which the person's card, push and Telegram
 * notice write in their language. The English itself is composed where
 * the request is made (service.ts, goals.ts), unchanged, since the socio
 * and the auto review read it; tests/approval-words-i18n.test.ts holds the
 * two to the same text in en-US.
 */
import type { ApprovalCadencePhrase, GoalSetWords, ScheduleCreateWords } from '@socio/shared/approval-words';

import { cadenceWords, parseCadence, type Cadence } from './cadence.js';

/**
 * A phrase cadence (`every day at 09:00`) as structured words: null for a
 * cron, and for text that isn't the phrase's normalized form (what
 * `parseCadence` stores), which is shown as written.
 */
export function cadencePhraseOf(text: string): ApprovalCadencePhrase | null {
    let cadence: Cadence;
    try {
        cadence = parseCadence(text);
    } catch {
        return null;
    }
    if (cadence.kind === 'cron' || cadence.text !== text) {
        return null;
    }
    const words = cadenceWords(text);
    return words.kind === 'minutes' || words.kind === 'hours' || words.kind === 'days' || words.kind === 'weeks'
        ? words
        : null;
}

/** A schedule's request; none when its job can't be named (its text is shown then). */
export function scheduleCreateWords(
    payload: {
        title: string;
        cadence: string;
        timezone: string;
        action: { kind: 'turn'; prompt: string } | { kind: 'job'; jobId: string };
    },
    firstRun: number,
    job: { name: string; version: number; timeoutSeconds: number } | undefined,
): ScheduleCreateWords | undefined {
    if (payload.action.kind === 'job' && !job) {
        return undefined;
    }
    return {
        code: 'schedule.create',
        values: {
            title: payload.title,
            cadence: payload.cadence,
            cadencePhrase: cadencePhraseOf(payload.cadence),
            timezone: payload.timezone,
            firstRun,
            action:
                payload.action.kind === 'turn'
                    ? { kind: 'turn', prompt: payload.action.prompt }
                    : { kind: 'job', name: job!.name, version: job!.version, seconds: job!.timeoutSeconds },
        },
    };
}

/** A goal's request. */
export function goalSetWords(goal: { title: string; cadence: string; detail?: string }): GoalSetWords {
    return {
        code: 'goal.set',
        values: {
            title: goal.title,
            cadence: goal.cadence,
            cadencePhrase: cadencePhraseOf(goal.cadence),
            detail: goal.detail || null,
        },
    };
}
