/**
 * Server page search: what
 * `GET /api/spaces/search` answers, and the freshness line every result
 * row shows.
 */

/** A piece of a snippet; `match` pieces are the words the query found. */
export interface SnippetPart {
    text: string;
    match: boolean;
}

/**
 * Why a page counts as fresh: its last edit, or its last use (someone
 * opened it from a search, or a Dot read it for someone), whichever
 * counts for more. Never who used it.
 */
export interface Freshness {
    basis: 'edited' | 'used';
    /** When (ms). */
    at: number;
}

export interface PageHit {
    id: string;
    spaceId: string;
    title: string;
    updatedAt: number;
    /** Plain text around the best match; the start of the body for a title hit. */
    snippet: SnippetPart[];
    /** `word`: words starting with the query's; `text`: inside words (trigram). */
    matched: 'word' | 'text';
    freshness: Freshness;
}

export interface PageSearchResult {
    /** The words searched, after normalizing (the corrected ones, if any). */
    query: string;
    /** Set when a misspelt word was replaced: the words searched instead. */
    corrected: string | null;
    results: PageHit[];
    /** Whether a next page (`offset + limit`) has more. */
    more: boolean;
}

/** Results per request: the palette's group size by default, at most 20. */
export const PAGE_SEARCH_LIMIT = 8;
export const PAGE_SEARCH_MAX_LIMIT = 20;
/** The deepest page: results come from the best 200 candidates. */
export const PAGE_SEARCH_MAX_OFFSET = 180;
/** Fewer characters than this, in all, are not sent to the server. */
export const PAGE_SEARCH_MIN_CHARS = 2;

/** Case, accents and spacing folded, as the palette matches titles. */
export const foldText = (text: string) =>
    text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** The snippet markers the server's FTS5 `snippet()` uses (control characters). */
export const MARK_OPEN = '\u0001';
export const MARK_CLOSE = '\u0002';

/** A marked snippet as parts; marker characters never reach the client. */
export function snippetParts(marked: string): SnippetPart[] {
    const parts: SnippetPart[] = [];
    let match = false;
    let text = '';
    const push = () => {
        if (text) {
            parts.push({ text, match });
        }
        text = '';
    };
    for (const ch of marked) {
        if (ch === MARK_OPEN || ch === MARK_CLOSE) {
            push();
            match = ch === MARK_OPEN;
        } else {
            text += ch;
        }
    }
    push();
    return parts;
}

const DAY = 86_400_000;
const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? '' : 's'}`;

/**
 * A freshness line as words to build, not English: `basis` and `range`
 * pick the line ("Edited … ago", "Used this …"), `when` is the signed
 * count for Intl.RelativeTimeFormat in that range (0 is today, this week
 * or this month; -3 is 3 of them ago). `months` is a use more than a
 * month ago, the one use said as a count. A client says it through
 * `spaces.nav:fresh.<basis>` with `range` as the context.
 */
export interface FreshnessWhen {
    basis: Freshness['basis'];
    range: 'day' | 'week' | 'month' | 'months' | 'year';
    when: number;
}

/**
 * When a page was edited or used, roughly: edits say how long ago (days
 * under two weeks, then weeks, months, years); uses only roughly when
 * (today, this week, this month, then months).
 */
export function freshnessWhen({ basis, at }: Freshness, now = Date.now()): FreshnessWhen {
    const days = Math.max(0, Math.floor((now - at) / DAY));
    if (basis === 'used') {
        return days < 1
            ? { basis, range: 'day', when: 0 }
            : days < 7
              ? { basis, range: 'week', when: 0 }
              : days < 31
                ? { basis, range: 'month', when: 0 }
                : { basis, range: 'months', when: -Math.floor(days / 30) };
    }
    return days < 14
        ? { basis, range: 'day', when: days ? -days : 0 }
        : days < 61
          ? { basis, range: 'week', when: -Math.floor(days / 7) }
          : days < 365
            ? { basis, range: 'month', when: -Math.floor(days / 30) }
            : { basis, range: 'year', when: -Math.floor(days / 365) };
}

/**
 * The freshness line in English, short: "Edited 3 days ago", "Used this
 * week". For the models' tools (page search's results); people's screens
 * say `freshnessWhen` in their language.
 */
export function freshnessLabel(freshness: Freshness, now = Date.now()) {
    const { basis, range, when } = freshnessWhen(freshness, now);
    const count = -when;
    if (basis === 'used') {
        return range === 'day'
            ? 'Used today'
            : range === 'months'
              ? `Used ${plural(count, 'month')} ago`
              : `Used this ${range}`;
    }
    if (range === 'day' && count < 2) {
        return count < 1 ? 'Edited today' : 'Edited yesterday';
    }
    return `Edited ${plural(count, range)} ago`;
}

/** What the operator page shows for one day (UTC). No query text. */
export interface SearchDay {
    day: string;
    queries: number;
    /** Searches that found nothing, after any correction. */
    empty: number;
    corrected: number;
    /** Searches the trigram index filled in. */
    trigram: number;
    /** Milliseconds, from a histogram (within about 9%). */
    p50: number | null;
    p95: number | null;
    p99: number | null;
    maxMs: number;
    /** Sizes measured with the first searches of the day. */
    sizes: SearchIndexSizes | null;
}

export interface SearchIndexSizes {
    pages: number;
    /** The plain-text copy (`page_search` and its key). */
    textBytes: number;
    /** The unicode61 word index with its prefix indexes. */
    wordBytes: number;
    trigramBytes: number;
}

/**
 * `GET /api/operator/page-search` (operators): the daily rollup of
 * search timings, newest day first, and the index's sizes now.
 */
export interface SearchStatsView {
    days: SearchDay[];
    now: SearchIndexSizes;
    /** Kept page revisions, which search never reads. */
    revisions?: PageRevisionStats;
}

/** Earlier states of pages kept on edits (`page_revisions`), operators only. */
export interface PageRevisionStats {
    revisions: number;
    /** Pages with at least one revision. */
    pages: number;
    /** The table and its index on disk. */
    bytes: number;
}
