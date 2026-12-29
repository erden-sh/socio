import type { ToolDefinition } from '@copilotkit/runtime/v2';
import type { z } from 'zod';

import type { ToolOutcome } from '@socio/shared/runs/tool-outcomes';

/** The `outcome` words of an answer that `TOOL_OUTCOMES` lacks. Free text (an approval's outcome) isn't one. */
type Unlisted<Answer> = Answer extends { outcome: infer Word }
    ? string extends Word
        ? never
        : Exclude<Word, ToolOutcome>
    : never;

/**
 * A socio's tool, as the runtime's `defineTool` takes it, whose answers use
 * only the outcomes the chat's list of steps can read: a word that
 * `TOOL_OUTCOMES` lacks doesn't compile, so no refusal shows as done.
 */
export function defineTool<Input extends z.ZodType, const Answer>(
    tool: {
        name: string;
        description: string;
        parameters: Input;
        execute: (input: z.output<Input>) => Promise<Answer>;
    } & ([Unlisted<Answer>] extends [never] ? unknown : { unlistedOutcome: Unlisted<Answer> }),
): ToolDefinition<Input> {
    // What the runtime's own makes of it, without loading the runtime here. Its type names the same
    // input through Standard Schema, which a generic Zod type can't be matched to.
    const { name, description, parameters, execute } = tool;
    return { name, description, parameters, execute } as unknown as ToolDefinition<Input>;
}
