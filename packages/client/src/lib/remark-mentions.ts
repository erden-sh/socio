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
function pattern(mentions: readonly MarkedMention[]) {
    const labels = [...new Set(mentions.map((mention) => mention.label.trim()).filter(Boolean))].sort(
        (a, b) => b.length - a.length,
    );
    if (!labels.length) {
        return undefined;
    }
    const names = labels.map((label) => label.split(/\s+/).map(escape).join('\\s+'));
    return new RegExp(`(?<![\\p{L}\\p{N}_])@(${names.join('|')})(?![\\p{L}\\p{N}_])`, 'giu');
}

function mark(node: MdNode, find: RegExp, byLabel: Map<string, string>) {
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
            const userId = byLabel.get(foldedName(match[1]!));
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
 * (`data-mention`, their id). Text that only looks like a mention stays
 * text; so do code, links and raw HTML.
 */
export const remarkMentions =
    ({ mentions }: { mentions: readonly MarkedMention[] }) =>
    (tree: MdNode) => {
        const find = pattern(mentions);
        if (!find) {
            return;
        }
        const byLabel = new Map(mentions.map((mention) => [foldedName(mention.label), mention.userId]));
        mark(tree, find, byLabel);
    };
