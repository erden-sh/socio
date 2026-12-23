/**
 * Which @mentions an issue comment's text keeps (CB-542): one rule set
 * for the server when it saves and delivers, and for the composer when
 * it counts toward the limit and builds what it sends.
 */
import { foldedName, PERSON_MENTIONS_MAX, tokenCounts } from '../rooms/room-people-mentions.js';

/** A mention that may be kept: valid on its own, before the text is checked. */
export interface MentionCandidate {
    userId: string;
    label: string;
    /** Picked in this save: it comes first for a name it shares. */
    picked: boolean;
    /** When it was mentioned (a stored mention's rank; after those, a new pick's). */
    ord: number;
}

/** Each candidate whose name has an `@` of its own, by name: picks first, then by when mentioned. */
function allocate(body: string, chosen: readonly MentionCandidate[], competitors: readonly string[]) {
    const counts = tokenCounts(body, [...competitors, ...chosen.map((one) => one.label)]);
    const byLabel = new Map<string, MentionCandidate[]>();
    for (const one of chosen) {
        const key = foldedName(one.label);
        byLabel.set(key, [...(byLabel.get(key) ?? []), one]);
    }
    const kept: MentionCandidate[] = [];
    for (const [label, group] of byLabel) {
        const ranked = [...group].sort((a, b) => Number(b.picked) - Number(a.picked) || a.ord - b.ord);
        kept.push(...ranked.slice(0, counts.get(label) ?? 0));
    }
    return kept;
}

/**
 * The candidates `body` keeps, in the order mentioned, at most `max`.
 *
 * - Every name in `competitors` competes for each `@`, so `@Bob Reyes`
 *   is never Bob's.
 * - A name several people share keeps as many of them as it has `@`s:
 *   picks first, then by when mentioned.
 * - A person may have two candidates, a pick and their stored mention:
 *   the pick is tried first, and the stored one stands if the text does
 *   not keep the pick (a renamed person picked as `@Robert` while the
 *   text still says `@Bob`), until no one else is displaced.
 * - The limit applies to what is kept, after the text was checked.
 */
export function reconcileMentions(
    body: string,
    candidates: readonly MentionCandidate[],
    competitors: readonly string[],
    max = PERSON_MENTIONS_MAX,
) {
    const preferred = new Map<string, MentionCandidate>();
    const fallback = new Map<string, MentionCandidate>();
    for (const one of candidates) {
        const before = preferred.get(one.userId);
        if (!before || (one.picked && !before.picked)) {
            if (before) {
                fallback.set(one.userId, before);
            }
            preferred.set(one.userId, one);
        } else if (!fallback.has(one.userId)) {
            fallback.set(one.userId, one);
        }
    }
    // Until it settles: a pick the text doesn't keep gives way to the
    // stored mention, which may displace another pick, which then gives
    // way to its own. Each person falls back once at most.
    let chosen = [...preferred.values()];
    let kept = allocate(body, chosen, competitors);
    for (;;) {
        const keptIds = new Set(kept.map((one) => one.userId));
        const next = chosen.map((one) => {
            const stored = fallback.get(one.userId);
            return !keptIds.has(one.userId) && one.picked && stored ? stored : one;
        });
        if (next.every((one, index) => one === chosen[index])) {
            break;
        }
        chosen = next;
        kept = allocate(body, chosen, competitors);
    }
    return kept.sort((a, b) => a.ord - b.ord).slice(0, max);
}
