type Leaf = string | number;

/**
 * Every text, number and field name in what someone is shown, as they would read it. JSON inside a text is opened
 * too: an escape there would put a letter before what follows it (`\n` before a token), and hide where it starts.
 */
export function leavesOf(shown: unknown): Leaf[] {
    if (typeof shown === 'number') {
        return [shown];
    }
    if (typeof shown === 'string') {
        const inside = /^\s*[[{"]/.test(shown) ? parsed(shown) : undefined;
        return inside === undefined ? [shown] : leavesOf(inside);
    }
    if (typeof shown !== 'object' || shown === null) {
        return [];
    }
    // As it is sent: a date is its text, and what isn't sent isn't shown.
    const sent =
        'toJSON' in shown && typeof shown.toJSON === 'function'
            ? (JSON.parse(JSON.stringify(shown)) as unknown)
            : shown;
    return sent === shown
        ? Array.isArray(shown)
            ? shown.flatMap(leavesOf)
            : Object.entries(shown).flatMap(([name, value]) => [name, ...leavesOf(value)])
        : leavesOf(sent);
}

function parsed(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}
