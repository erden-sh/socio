import { foldedName } from '@socio/shared/rooms/room-people-mentions';

/** The parts of a Markdown tree (mdast) the plugin reads and writes. */
interface MdNode {
    type: string;
    value?: string;
    url?: string;
    children?: MdNode[];
    position?: { start: { offset?: number }; end: { offset?: number } };
    data?: { hProperties?: Record<string, string> };
}

/** One member the text mentions, as the server checked it (CB-542). */
export interface MarkedMention {
    userId: string;
    /** The name the text gives them after `@`. */
    label: string;
}

/** Nodes whose inline children a mention may sit among. */
const PHRASING = new Set(['paragraph', 'heading', 'tableCell', 'emphasis', 'strong', 'delete']);
/** Nodes a mention may sit inside one of. */
const BLOCKS = new Set(['root', 'blockquote', 'list', 'listItem', 'table', 'tableRow', 'footnoteDefinition']);
/** Inline nodes a mention never covers: a link, an image, raw HTML, a footnote. */
const OPAQUE = new Set(['link', 'linkReference', 'image', 'imageReference', 'html', 'footnoteReference', 'break']);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `@Name` for each name, as a whole mention: not after a letter, digit or
 * underscore (an email address is no mention), nor running on into a
 * word; any case, spaces folded; the longest name first, so `@Ana Lima`
 * is Ana Lima's, not Ana's.
 */
function pattern(labels: readonly string[]) {
    const unique = [...new Set(labels.map((label) => label.trim()).filter(Boolean))].sort(
        (a, b) => b.length - a.length,
    );
    if (!unique.length) {
        return undefined;
    }
    const names = unique.map((label) => label.split(/\s+/).map(escape).join('\\s+'));
    return new RegExp(`(?<![\\p{L}\\p{N}_])@(${names.join('|')})(?![\\p{L}\\p{N}_])`, 'giu');
}

const startOf = (node: MdNode) => node.position?.start.offset;
const endOf = (node: MdNode) => node.position?.end.offset;

/** Where a mention at `[from, to)` of the source goes: a run of one parent's children. */
interface Spot {
    parent: MdNode;
    first: number;
    last: number;
    from: number;
    to: number;
}

/** ASCII punctuation, which a backslash escapes in Markdown. */
const PUNCTUATION = /[!-/:-@[-`{-~]/;
/** A character reference (`&amp;`, `&#38;`, `&#x26;`). */
const REFERENCE = /^&(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|[A-Za-z][A-Za-z\d]{1,31});/;

/** Whether `S[i]` follows only indentation or quote markers since a line break. */
function atLineStart(S: string, i: number) {
    let k = i - 1;
    while (k >= 0 && (S[k] === ' ' || S[k] === '\t' || S[k] === '>')) {
        k--;
    }
    return k >= 0 && S[k] === '\n';
}

/**
 * For each offset into a text node's source, the offset into its text
 * (-1 inside an escape or a character reference), or undefined if the two
 * can't be lined up. The source differs from the text by backslash
 * escapes, character references, and indentation or quote markers on
 * continued lines.
 */
function align(S: string, V: string): Int32Array | undefined {
    const map = new Int32Array(S.length + 1).fill(-1);
    const failed = new Set<number>();
    const go = (i: number, j: number): boolean => {
        for (;;) {
            map[i] = j;
            if (i === S.length) {
                return j === V.length;
            }
            const c = S[i]!;
            if (c === '\\' && i + 1 < S.length && PUNCTUATION.test(S[i + 1]!) && V[j] === S[i + 1]) {
                map[i + 1] = -1;
                i += 2;
                j += 1;
                continue;
            }
            if (c === '&') {
                const reference = REFERENCE.exec(S.slice(i, i + 40));
                if (reference) {
                    const key = i * (V.length + 1) + j;
                    if (failed.has(key)) {
                        return false;
                    }
                    // A reference reads as one or two characters, or as itself if it names none.
                    for (const width of [1, 2]) {
                        if (j + width <= V.length && go(i + reference[0].length, j + width)) {
                            map.fill(-1, i + 1, i + reference[0].length);
                            map[i] = j;
                            return true;
                        }
                    }
                    if (V[j] === '&' && go(i + 1, j + 1)) {
                        map[i] = j;
                        return true;
                    }
                    failed.add(key);
                    return false;
                }
            }
            // Indentation and quote markers on a continued line aren't text;
            // one that could also be the text's own character is tried both ways.
            if ((c === ' ' || c === '\t' || c === '>') && atLineStart(S, i)) {
                if (j < V.length && c === V[j]) {
                    const key = -(i * (V.length + 1) + j) - 1;
                    if (failed.has(key)) {
                        return false;
                    }
                    if (go(i + 1, j) || go(i + 1, j + 1)) {
                        map[i] = j;
                        return true;
                    }
                    failed.add(key);
                    return false;
                }
                i++;
                continue;
            }
            if (j < V.length && c === V[j]) {
                i++;
                j++;
                continue;
            }
            const space = c === ' ' || c === '\t';
            // Spaces before a line break aren't text either.
            if ((space && /^[ \t]*\r?\n/.test(S.slice(i, i + 80))) || c === '\r') {
                i++;
                continue;
            }
            return false;
        }
    };
    return go(0, 0) ? map : undefined;
}

const alignments = new WeakMap<MdNode, Int32Array | null>();

/** Where source offset `at` falls in a text node's text, if it falls between characters. */
function textOffset(source: string, node: MdNode, at: number) {
    const start = startOf(node)!;
    if (at === start) {
        return 0;
    }
    if (node.type !== 'text' || node.value === undefined) {
        return at === endOf(node) ? 0 : undefined;
    }
    if (at === endOf(node)) {
        return node.value.length;
    }
    if (!alignments.has(node)) {
        alignments.set(node, align(source.slice(start, endOf(node)), node.value) ?? null);
    }
    const offset = alignments.get(node)?.[at - start];
    return offset === undefined || offset < 0 ? undefined : offset;
}

/** Whether `at` can split this node: at its edges, or between two characters of its text. */
function splits(source: string, node: MdNode, at: number) {
    return textOffset(source, node, at) !== undefined;
}

/**
 * The run of inline children a mention at `[from, to)` of the source
 * covers, if it can be one: inside one paragraph (or heading, cell,
 * emphasis), never in code, a link or raw HTML, and covering whole
 * markup (`@Bob *QA*` takes the emphasis with it) or splitting only text.
 */
function locate(source: string, node: MdNode, from: number, to: number): Spot | undefined {
    const children = node.children ?? [];
    const first = children.findIndex((child) => startOf(child)! <= from && from < endOf(child)!);
    const last = children.findIndex((child) => startOf(child)! < to && to <= endOf(child)!);
    if (first < 0 || last < 0) {
        return undefined;
    }
    const one = children[first]!;
    if (first === last && (PHRASING.has(one.type) || BLOCKS.has(one.type))) {
        return locate(source, one, from, to);
    }
    if (!PHRASING.has(node.type)) {
        return undefined;
    }
    const run = children.slice(first, last + 1);
    if (run.some((child) => OPAQUE.has(child.type) || (child.type === 'inlineCode' && run.length === 1))) {
        return undefined;
    }
    const head = children[first]!;
    const tail = children[last]!;
    if (!splits(source, head, from) || !splits(source, tail, to)) {
        return undefined;
    }
    return { parent: node, first, last, from, to };
}

/**
 * A remark plugin: each `@Name` in a comment that the server says
 * mentions a member (CB-542) is marked for a mention chip
 * (`data-mention`, their id). It reads the comment as written, before
 * Markdown or issue keys split a name (`@Bob *QA*`, `@Ops CB-12`), and
 * never marks one in code, a link or raw HTML.
 *
 * Every name competes for an `@`: the mentioned ones and `others` (the
 * workspace's), so `@Bob Reyes` is never Bob's. A name one mentioned
 * member has is theirs each time it appears. Members who share a name
 * take its `@`s in the text in the order they were mentioned, as the
 * server kept them.
 */
export const remarkMentions =
    ({ mentions, others = [] }: { mentions: readonly MarkedMention[]; others?: readonly string[] }) =>
    (tree: MdNode, file: { value?: unknown }) => {
        const source = typeof file.value === 'string' ? file.value : '';
        const find = pattern([...mentions.map((mention) => mention.label), ...others]);
        if (!find || !source || startOf(tree) === undefined) {
            return;
        }
        const byLabel = new Map<string, string[]>();
        for (const mention of mentions) {
            const key = foldedName(mention.label);
            byLabel.set(key, [...(byLabel.get(key) ?? []), mention.userId]);
        }
        const marks: (Spot & { userId: string })[] = [];
        const used = new Map<string, number>();
        for (const match of source.matchAll(find)) {
            const members = byLabel.get(foldedName(match[1]!));
            if (!members?.length) {
                continue;
            }
            const spot = locate(source, tree, match.index, match.index + match[0].length);
            if (!spot) {
                continue;
            }
            // One member's name is theirs every time; a shared one's `@`s go in order, one each.
            const key = foldedName(match[1]!);
            const taken = used.get(key) ?? 0;
            if (members.length > 1 && taken >= members.length) {
                continue;
            }
            used.set(key, taken + 1);
            const userId = members.length === 1 ? members[0]! : members[taken]!;
            marks.push({ ...spot, userId });
        }
        // Last first, so each parent's earlier children keep their places.
        for (const mark of marks.reverse()) {
            const children = mark.parent.children!;
            const head = children[mark.first]!;
            const tail = children[mark.last]!;
            const parts: MdNode[] = [];
            if (mark.from > startOf(head)!) {
                // Placed, so an earlier mention in the same text still finds it.
                parts.push({
                    type: 'text',
                    value: head.value!.slice(0, textOffset(source, head, mark.from)),
                    position: { start: { offset: startOf(head) }, end: { offset: mark.from } },
                });
            }
            parts.push({
                type: 'link',
                url: '#',
                children: [{ type: 'text', value: source.slice(mark.from, mark.to) }],
                data: { hProperties: { dataMention: mark.userId } },
            });
            if (mark.to < endOf(tail)!) {
                parts.push({
                    type: 'text',
                    value: tail.value!.slice(textOffset(source, tail, mark.to)),
                    position: { start: { offset: mark.to }, end: { offset: endOf(tail) } },
                });
            }
            children.splice(mark.first, mark.last - mark.first + 1, ...parts);
        }
    };
