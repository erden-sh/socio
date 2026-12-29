import { MODULE_IDS } from '@socio/shared/modules';
import type { Space } from '@socio/shared/types';

export type PromptSuggestion = 'help' | 'summarize' | 'draft' | 'schedule';

/**
 * What a new person is offered under the ask box, by rule: only what they
 * can open. Prompts fill the box (nothing is sent for them), and only when
 * a socio can be asked; `space` is one they can read, for those about one.
 */
export function suggestForNewPerson({
    canAsk,
    spaces,
    reachable,
}: {
    canAsk: boolean;
    spaces: readonly Space[];
    reachable: ReadonlySet<string>;
}): { prompts: PromptSuggestion[]; space?: string } {
    const space = reachable.has(MODULE_IDS.spaces) ? spaces[0]?.name : undefined;
    const prompts: PromptSuggestion[] = !canAsk
        ? []
        : [
              'help',
              ...(space ? (['summarize', 'draft'] as const) : []),
              ...(reachable.has(MODULE_IDS.schedules) ? (['schedule'] as const) : []),
          ];
    return { prompts, space };
}
