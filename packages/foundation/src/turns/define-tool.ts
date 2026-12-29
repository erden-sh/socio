import type { ToolDefinition } from '@copilotkit/runtime/v2';
import type { z } from 'zod';

import type { ToolOutcome } from '@socio/shared/runs/tool-outcomes';

/**
 * What keeps an answer from being read: an `outcome` that `TOOL_OUTCOMES`
 * lacks, or one whose words the type lost on the way (a helper that answers
 * `unknown`, or `outcome: string`). Only an approved action's is free text.
 */
type Unread<Answer> = unknown extends Answer ? 'an answer of unknown type' : UnreadWord<Answer>;
type UnreadWord<Answer> = Answer extends { status: 'approved' }
    ? never
    : Answer extends object
      ? 'outcome' extends keyof Answer
          ? string extends Answer['outcome']
              ? 'an outcome of any text'
              : Exclude<Answer['outcome'], ToolOutcome | undefined>
          : never
      : never;

/**
 * What a tool passes on from outside Socio, such as a computer or an app's
 * page: no `outcome` of Socio's is in it. Say so where it is passed on.
 */
export type OutsideAnswer = string | { outcome?: undefined };

/** `Answer` when the chat can read it, else what is wrong with it, which no answer is. */
type Read<Answer> = [Unread<Answer>] extends [never] ? Answer : { unreadOutcome: Unread<Answer> };

/**
 * A socio's tool, as the runtime's `defineTool` takes it, whose answers use
 * only the outcomes the chat's list of steps can read: a word that
 * `TOOL_OUTCOMES` lacks doesn't compile, so no refusal shows as done. A
 * helper around `execute` has to keep the type of what it answers.
 */
export function defineTool<Input extends z.ZodType, const Answer>(tool: {
    name: string;
    description: string;
    parameters: Input;
    // The answer's type comes from the first, and is held to the second.
    execute: (input: z.output<Input>) => Promise<Answer> & Promise<Read<NoInfer<Answer>>>;
}): ToolDefinition<Input> {
    // What the runtime's own makes of it, without loading the runtime here. Its type names the same
    // input through Standard Schema, which a generic Zod type can't be matched to.
    const { name, description, parameters, execute } = tool;
    return { name, description, parameters, execute } as unknown as ToolDefinition<Input>;
}
