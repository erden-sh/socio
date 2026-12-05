import { CircleCheck, Info, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';

import { useTranslation } from '@socio/i18n/react';

import { useBlockWords } from './Block';

/** Figures a text binds by name (`{{ tile.kpis.net }}`), already formatted by the host. */
export type Bindings = Readonly<Record<string, string>>;

const BINDING = /\{\{\s*([A-Za-z0-9_.:-]{1,128})\s*\}\}/g;

interface HastNode {
    type: string;
    value?: string;
    tagName?: string;
    properties?: Record<string, unknown>;
    children?: HastNode[];
}

/**
 * Puts each `{{ name }}` in the rendered text as a bold text node, after
 * Markdown is parsed: a bound value is never Markdown or HTML. A name
 * with no value shows a dash.
 */
function bindFigures(bindings: Bindings) {
    const visit = (node: HastNode) => {
        if (!node.children) {
            return;
        }
        node.children = node.children.flatMap((child) => {
            if (child.type !== 'text' || !child.value?.includes('{{')) {
                visit(child);
                return [child];
            }
            const parts: HastNode[] = [];
            let last = 0;
            for (const match of child.value.matchAll(BINDING)) {
                if (match.index > last) {
                    parts.push({ type: 'text', value: child.value.slice(last, match.index) });
                }
                parts.push({
                    type: 'element',
                    tagName: 'strong',
                    properties: { className: ['bound'] },
                    children: [
                        {
                            type: 'text',
                            // Only the bindings given: never `constructor` or `toString` from the prototype.
                            value: Object.hasOwn(bindings, match[1]!) ? (bindings[match[1]!] ?? '—') : '—',
                        },
                    ],
                });
                last = match.index + match[0].length;
            }
            if (last < child.value.length) {
                parts.push({ type: 'text', value: child.value.slice(last) });
            }
            return parts;
        });
    };
    return () => (tree: HastNode) => visit(tree);
}

/** Links are `https:` or in the workspace (a path); anything else is dropped. */
export function safeHref(url: string) {
    if (/^\/(?!\/)/.test(url) || url.startsWith('#')) {
        return url;
    }
    try {
        return new URL(url).protocol === 'https:' ? url : '';
    } catch {
        return '';
    }
}

const components: Components = {
    a: ({ href, children }) =>
        href ? (
            <a href={href} {...(href.startsWith('https:') ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
                {children}
            </a>
        ) : (
            <>{children}</>
        ),
};

/**
 * Markdown as a block shows it: HTML off, links only
 * `https:` and in-workspace, no images (a definition could carry a
 * tracking address), and bound figures in bold.
 */
export function BlockMarkdown({ text, bindings = {} }: { text: string; bindings?: Bindings }) {
    return (
        <div className="block-prose">
            <ReactMarkdown
                skipHtml
                disallowedElements={['img', 'iframe', 'script', 'style']}
                unwrapDisallowed
                urlTransform={safeHref}
                rehypePlugins={[bindFigures(bindings)]}
                components={components}
            >
                {text}
            </ReactMarkdown>
        </div>
    );
}

/** A text block: reading size, bound figures in bold. */
export function TextBlock({
    text,
    bindings,
    label,
    children,
}: {
    text: string;
    bindings?: Bindings;
    label?: string;
    /** Below the text: the dashboard's `Notes`. */
    children?: ReactNode;
}) {
    return (
        <section className="data-block" aria-label={label}>
            <div className="block-body">
                <BlockMarkdown text={text} bindings={bindings} />
                {children}
            </div>
        </section>
    );
}

const CALLOUT_ICONS = { info: Info, warning: TriangleAlert, success: CircleCheck } as const;

/**
 * A callout: full width, a tinted band with an icon, a bold
 * first sentence, then the rest. The icon has a word for screen readers.
 */
export function Callout({
    tone,
    lead,
    text,
    bindings,
}: {
    tone: 'info' | 'warning' | 'success';
    /** The bold first sentence. */
    lead: string;
    text?: string;
    bindings?: Bindings;
}) {
    const { t } = useTranslation(['blocks']);
    if (!useBlockWords()) {
        return null;
    }
    const Icon = CALLOUT_ICONS[tone];
    return (
        <aside className="block-callout" data-tone={tone} role="note">
            <Icon aria-hidden="true" />
            <div className="block-prose">
                <span className="sr-only">{t('blocks:callout.tone', { context: tone })} </span>
                <strong>{lead}</strong> {text && <BlockMarkdownInline text={text} bindings={bindings} />}
            </div>
        </aside>
    );
}

/** The rest of a callout's first paragraph: Markdown without its own paragraph. */
function BlockMarkdownInline({ text, bindings = {} }: { text: string; bindings?: Bindings }) {
    return (
        <ReactMarkdown
            skipHtml
            disallowedElements={['img', 'iframe', 'script', 'style']}
            unwrapDisallowed
            urlTransform={safeHref}
            rehypePlugins={[bindFigures(bindings)]}
            components={{ ...components, p: ({ children }) => <>{children}</> }}
        >
            {text}
        </ReactMarkdown>
    );
}

/** How the numbers are built: folded at the bottom of a dashboard. */
export function Notes({ text, bindings }: { text: string; bindings?: Bindings }) {
    const { t } = useTranslation(['blocks']);
    if (!useBlockWords()) {
        return null;
    }
    return (
        <details className="block-notes">
            <summary>{t('blocks:notes.summary')}</summary>
            <BlockMarkdown text={text} bindings={bindings} />
        </details>
    );
}
