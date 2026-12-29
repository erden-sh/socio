import type { ToolDefinition } from '@copilotkit/runtime/v2';
import type { z } from 'zod';

import type { ApprovedStatus, RefusedStatus, ToolOutcome } from '@socio/shared/runs/tool-outcomes';

/**
 * What keeps an answer from being read: an `outcome` that `TOOL_OUTCOMES`
 * lacks, or one whose words the type lost on the way (a helper that answers
 * `unknown`, `object` or `outcome: string`). Only an approval's is free
 * text: its `status` says whether it was approved or denied. Each of a union's answers counts, so a helper's own `catch`
 * hides nothing.
 */
type Unread<Answer> = unknown extends Answer ? 'an answer of unknown type' : UnreadOne<Answer>;
type UnreadOne<Answer> = Answer extends { status: ApprovedStatus | RefusedStatus }
    ? never
    : Answer extends object
      ? [keyof Answer] extends [never]
          ? 'an object of unknown fields'
          : 'outcome' extends keyof Answer
            ? string extends Answer['outcome']
                ? 'an outcome of any text'
                : Exclude<Answer['outcome'], ToolOutcome | undefined>
            : never
      : never;

/** `Tool` when its answer can be read, else what is wrong with the answer. */
export type ReadAnswer<Answer, Tool> = [Unread<Answer>] extends [never] ? Tool : { unread: Unread<Answer> };

/**
 * What a helper gives that adds fields of its own to an answer: `Given` when
 * the answer it was handed can be read, else `unknown`, which no tool takes.
 * Without this, the added fields hide that the answer's own were lost.
 */
export type WhenRead<Answer, Given> = [Unread<Answer>] extends [never] ? Given : unknown;

/**
 * What a tool passes on from outside Socio, such as a computer or an app's
 * page: no `outcome` of Socio's is in it. Say so where it is passed on.
 */
export type OutsideAnswer = string | { outcome?: undefined };

/**
 * A socio's tool, as the runtime's `defineTool` takes it, whose answers use
 * only the outcomes the chat's list of steps can read. With any other answer
 * the result is no `ToolDefinition` but says what is wrong (`unread`), so it
 * doesn't compile where the tool is used and no refusal shows as done. The
 * check is on the result because only there is the answer's type final. A
 * helper around `execute` has to keep the type of what it answers; never cast
 * the result.
 */
export function defineTool<Input extends z.ZodType, const Answer>(tool: {
    name: string;
    description: string;
    parameters: Input;
    execute: (input: z.output<Input>) => Promise<Answer>;
}): ReadAnswer<Answer, ToolDefinition<Input>> {
    // What the runtime's own makes of it, without loading the runtime here.
    const { name, description, parameters, execute } = tool;
    return { name, description, parameters, execute } as never;
}
