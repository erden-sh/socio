import type { RoomTurnProblem } from '@socio/shared/rooms/room-view';
import { isTurnFailure, timeLimitOf, type TurnFailure } from '@socio/shared/turn-failures';

import { chat as line, type Line, type Words, webRooms } from '../i18n/words';

// A failed turn's words in the app, by its code: shared's `TURN_FAILURE_MESSAGES`,
// `ROOM_FAILURE_NOTES` and `problemText` (rooms/room-view.ts) as keys of `app.chat`
// (words.ts). A code maps to a key, never to text a server or provider wrote; a code
// the table doesn't know says the fallback. Their English is shared's, word for word
// (tests/i18n/chat.test.ts holds them to it), since the web says shared's in English.
// No React Native here: tests run it under Node.

/** What the sender reads for a failed turn, by its code (shared's `TURN_FAILURE_MESSAGES`). */
export const TURN_FAILURE_LINES: Readonly<Record<TurnFailure, Words>> = {
    model_rejected: line('failures.you.model-rejected'),
    model_unavailable: line('failures.you.model-unavailable'),
    model_config: line('failures.you.model-config'),
    no_inference: line('failures.you.no-inference'),
    no_inference_operator: line('failures.you.no-inference-operator'),
    no_inference_choice: line('failures.you.no-inference-choice'),
    time_limit: line('failures.you.time-limit'),
    tool_call: line('failures.you.tool-call'),
    output_limit: line('failures.you.output-limit'),
    skill_context: line('failures.you.skill-context'),
    stopped: line('failures.you.stopped'),
    failed: line('failures.you.failed'),
    cycle_tokens: line('failures.you.cycle-tokens'),
    cycle_spend: line('failures.you.cycle-spend'),
    cycle_handoffs: line('failures.you.cycle-handoffs'),
    cycle_rate: line('failures.you.cycle-rate'),
    cycle_ended: line('failures.you.cycle-ended'),
    room_access: line('failures.you.room-access'),
    person_inactive: line('failures.you.person-inactive'),
};

/** What the room's other members read, about `who` sent it (shared's `ROOM_FAILURE_NOTES`). */
export const ROOM_FAILURE_LINES: Readonly<Record<TurnFailure, (who: Line) => Words>> = {
    model_rejected: () => line('failures.room.model-rejected'),
    model_unavailable: () => line('failures.room.model-unavailable'),
    model_config: () => line('failures.room.model-config'),
    no_inference: (who) => line('failures.room.no-inference', { who }),
    no_inference_operator: () => line('failures.room.no-inference-operator'),
    no_inference_choice: (who) => line('failures.room.no-inference-choice', { who }),
    time_limit: () => line('failures.room.time-limit'),
    tool_call: () => line('failures.room.tool-call'),
    output_limit: () => line('failures.room.output-limit'),
    skill_context: () => line('failures.room.skill-context'),
    stopped: () => line('failures.room.stopped'),
    failed: () => line('failures.room.failed'),
    cycle_tokens: () => line('failures.room.cycle-tokens'),
    cycle_spend: () => line('failures.room.cycle-spend'),
    cycle_handoffs: () => line('failures.room.cycle-handoffs'),
    cycle_rate: () => line('failures.room.cycle-rate'),
    cycle_ended: () => line('failures.room.cycle-ended'),
    room_access: (who) => line('failures.room.room-access', { who }),
    person_inactive: (who) => line('failures.room.person-inactive', { who }),
};

/** A turn that ended in an error of no known kind, to its sender (shared's `TURN_PROBLEM_FALLBACK`). */
export const TURN_PROBLEM_FALLBACK_LINE = line('failures.you.unknown');
/** The same, to the room's other members (shared's `ROOM_PROBLEM_FALLBACK`). */
export const ROOM_PROBLEM_FALLBACK_LINE = line('failures.room.unknown');
/** Who sent a message whose sender has no name. */
export const ITS_SENDER = line('failures.its-sender');

/** A time limit that names its length (shared's `timeLimitMessage(ms)`): whole minutes, else seconds. */
export function timeLimitLine(ms: number): Words {
    return ms % 60_000 === 0
        ? line('failures.you.time-limit-named', { context: 'minutes', count: ms / 60_000 })
        : line('failures.you.time-limit-named', { context: 'seconds', count: ms / 1000 });
}

/**
 * A room's line for a failed or cut-off turn (shared's `problemText`): to its sender, the
 * reason Socio gave, quoted; to everyone else, whose message went unanswered and why.
 */
export function problemLine(problem: RoomTurnProblem): Words {
    const kind = isTurnFailure(problem.code) ? problem.code : undefined;
    if (problem.author?.you) {
        // A time limit names its length only when `message` is exactly the fixed text for one.
        const limit = kind === 'time_limit' ? timeLimitOf(problem.message) : undefined;
        const said = !kind
            ? TURN_PROBLEM_FALLBACK_LINE
            : limit === undefined
              ? TURN_FAILURE_LINES[kind]
              : timeLimitLine(limit);
        return line('failures.yours', { said });
    }
    const who: Line = problem.author?.name || ITS_SENDER;
    const why = kind ? ROOM_FAILURE_LINES[kind](who) : ROOM_PROBLEM_FALLBACK_LINE;
    return problem.author
        ? line('failures.theirs', { name: problem.author.name || webRooms('speaker.team-member'), why })
        : line('failures.a-message', { why });
}
