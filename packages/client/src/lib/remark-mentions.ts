import { foldedName } from '@socio/shared/rooms/room-people-mentions';

/** The parts of a Markdown tree (mdast) the plugin reads and writes. */
interface MdNode {
    type: string;
    value?: string;
    url?: string;
    children?: MdNode[];
    data?: { hProperties?: Record<string, string> };
}

/** One member the text mentions, as the server checked it (CB-542). */
export interface MarkedMention {
    userId: string;
    /** The name the text gives them after `@`. */
    label: string;
}

/** Text that is a link or code already stays as it is. */
const KEEP = new Set(['link', 'linkReference', 'definition', 'inlineCode', 'code', 'html']);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `@label` for each mention, as a whole mention: not after a letter, digit
 * or underscore (an email address is no mention), nor running on into a
 * word; any case, spaces folded; the longest label first, so `@Ana Lima`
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

/** Each name's members in the order mentioned, taken one per `@` in the text. */
type Queues = Map<string, string[]>;

function mark(node: MdNode, find: RegExp, byLabel: Queues) {
    if (!node.children || KEEP.has(node.type)) {
        return;
    }
    node.children = node.children.flatMap((child) => {
        if (child.type !== 'text' || !child.value) {
            mark(child, find, byLabel);
            return [child];
        }
        const text = child.value;
        const parts: MdNode[] = [];
        let last = 0;
        for (const match of text.matchAll(find)) {
            const userId = byLabel.get(foldedName(match[1]!))?.shift();
            if (!userId) {
                continue;
            }
            if (match.index > last) {
                parts.push({ type: 'text', value: text.slice(last, match.index) });
            }
            parts.push({
                type: 'link',
                url: '#',
                children: [{ type: 'text', value: match[0] }],
                data: { hProperties: { dataMention: userId } },
            });
            last = match.index + match[0].length;
        }
        if (!parts.length) {
            return [child];
        }
        if (last < text.length) {
            parts.push({ type: 'text', value: text.slice(last) });
        }
        return parts;
    });
}

/**
 * A remark plugin: each `@Name` in a comment that the server says
 * mentions a member (CB-542) is marked for a mention chip
 * (`data-mention`, their id). Two members with one name take its `@`s in
 * the text in the order they were mentioned, as the server keeps them.
 * `others` are the names that compete for an `@` without being mentioned
 * (`@Bob Reyes` is never Bob's). Text that only looks like a mention
 * stays text; so do code, links and raw HTML.
 */
export const remarkMentions =
    ({ mentions, others = [] }: { mentions: readonly MarkedMention[]; others?: readonly string[] }) =>
    (tree: MdNode) => {
        const find = pattern([...mentions.map((mention) => mention.label), ...others]);
        if (!find) {
            return;
        }
        const byLabel: Queues = new Map();
        for (const mention of mentions) {
            const key = foldedName(mention.label);
            byLabel.set(key, [...(byLabel.get(key) ?? []), mention.userId]);
        }
        mark(tree, find, byLabel);
    };

/** What Markdown reads as markup inside a name: emphasis, code, links, strikethrough, HTML. */
const MARKUP = /[\\`*_[\]~<>]/g;
/** Fenced code blocks and inline code: their text stays as written. */
const CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|(`+)[\s\S]*?\2)/;

/**
 * The comment's text with each mention of a name that has Markdown in it
 * (`@Bob *QA*`) escaped, so it stays one run of text the plugin can mark
 * instead of turning into emphasis. Code is left alone, and so is every
 * other name.
 */
export function escapeMentionMarkup(text: string, mentions: readonly MarkedMention[]) {
    const labels = mentions.map((mention) => mention.label).filter((label) => /[\\`*_[\]~<>]/.test(label));
    const find = pattern(labels);
    if (!find) {
        return text;
    }
    return text
        .split(CODE)
        .map((part: string | undefined, index) => {
            // split keeps each code run (index 1 of 3) and its backticks (2 of 3, dropped).
            if (index % 3 === 2) {
                return '';
            }
            if (index % 3 === 1) {
                return part ?? '';
            }
            return (part ?? '').replace(find, (token) => token.replace(MARKUP, (char) => `\\${char}`));
        })
        .join('');
}
