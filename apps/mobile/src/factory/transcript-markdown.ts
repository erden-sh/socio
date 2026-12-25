import { markdownParts } from '../chat/markdown';

// A session's messages as Markdown the renderer may have (board S2): Claude Code writes Markdown, and
// the phone showed its marks raw. Without React Native, so Node tests hold it.

/**
 * The text made safe for the renderer (chat/markdown.ts: images become links, `<video>` is
 * defused), every fenced block kept as code: a transcript has no Socio charts to draw.
 */
export function transcriptMarkdown(text: string): string {
    return markdownParts<never>(text, () => null)
        .map((part) => (part.kind === 'markdown' ? part.text : ''))
        .join('\n');
}

/**
 * Where a tapped link goes: an http(s) address opens in the system browser; anything else (a path,
 * `mailto:`, an app's scheme, `javascript:`) opens nothing. The Factory app has no workspace, so no
 * link opens one of Socio's screens.
 */
export function outsideLink(href: string): string | null {
    const trimmed = href.trim();
    if (!/^https?:\/\//i.test(trimmed)) {
        return null;
    }
    try {
        const url = new URL(trimmed);
        return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
    } catch {
        return null;
    }
}
