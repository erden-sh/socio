import type { ChatItem } from '../net/factory/chat';

// What the Chat screen says about the broker's records, without React Native, so Node tests hold it.

export const NOTHING_YET = 'Nothing has happened in this task yet.';

/** "Bash: rm -rf ./build": a tool card's one line. */
export function toolLine(item: Extract<ChatItem, { kind: 'tool' }>): string {
    return item.input === '' ? item.name : `${item.name}: ${item.input}`;
}

export function turnEndLine(item: Extract<ChatItem, { kind: 'turn-end' }>): string {
    return item.ok ? 'Turn finished' : 'Turn failed';
}

/** New items after those already shown, by event id, so a second read adds only what came since. */
export function mergeItems(shown: readonly ChatItem[], fresh: readonly ChatItem[]): readonly ChatItem[] {
    const seen = new Set(shown.map((item) => item.id));
    return [...shown, ...fresh.filter((item) => !seen.has(item.id))];
}
