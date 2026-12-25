import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

// MarkdownView is MarkdownBlock without a workspace (the Factory app's transcripts): the origin whose
// issue links are chips and what a tapped link does come from the caller. MarkdownBlock passes the
// workspace's origin and its own link handling, so the Socio chat renders and opens links as before.

const opened: { href: string; how: unknown }[] = [];
/** Off: no workspace, as in the Factory app; its hooks throw, as they do outside a workspace's providers. */
const scope = { workspace: true };
const noWorkspace = () => {
    throw new Error('no workspace here');
};
const ORIGIN = 'https://acme.socio.example';

vi.mock('react-native', () => ({
    Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios ?? options.default },
    StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 },
    useWindowDimensions: () => ({ fontScale: 1, width: 390, height: 844 }),
    View: ({ children }: { children?: ReactNode }) => h('view', null, children),
}));
vi.mock('react-native-enriched-markdown', () => ({
    EnrichedMarkdownText: (props: Record<string, unknown>) => h('enriched', props),
}));
vi.mock('react-native-svg', () => ({
    default: () => null,
    Circle: () => null,
    Line: () => null,
    Path: () => null,
    Text: () => null,
}));
vi.mock('../../src/live', () => ({
    useWorkspaceScope: () => (scope.workspace ? { workspace: { origin: ORIGIN } } : noWorkspace()),
    useCollections: () => (scope.workspace ? {} : noWorkspace()),
    useLiveQuery: () => (scope.workspace ? { data: [] } : noWorkspace()),
    useSyncOnFocus: () => undefined,
}));
vi.mock('../../src/screens/open-link', () => ({
    useOpenLink: () => (scope.workspace ? (href: string, how?: unknown) => opened.push({ href, how }) : noWorkspace()),
}));
vi.mock('../../src/theme/scheme', () => ({ useScheme: () => 'light' }));
vi.mock('../../src/i18n/use-t', () => ({ useSay: () => (line: unknown) => String(line) }));
vi.mock('../../src/shell/queries', () => ({ issuesQuery: () => null }));
vi.mock('../../src/sync/issues', () => ({ ISSUES: {} }));
vi.mock('../../src/screens/issue-card', () => ({ IssueCardStack: () => null }));
vi.mock('../../src/ui', () => ({ Text: ({ children }: { children?: ReactNode }) => h('text', null, children) }));

const { MarkdownBlock, MarkdownView } = await import('../../src/screens/chat-markdown');

function enrichedOf(element: ReturnType<typeof h>) {
    let tree: ReactTestRenderer | undefined;
    act(() => {
        tree = create(element);
    });
    const node = tree!.root.find((candidate) => (candidate.type as unknown) === 'enriched');
    return node.props as {
        markdown: string;
        selectable: boolean;
        markdownStyle: { linkVariants: Record<string, unknown>; paragraph: unknown };
        onLinkPress: (event: { url: string }) => void;
    };
}

const issuePattern = (origin: string) =>
    `^(?:${origin.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')})?/issues/CB-[1-9][0-9]{0,8}$`;

describe('MarkdownBlock in the Socio chat (unchanged)', () => {
    it("styles the workspace's issue links as chips and opens links in the app where it can", () => {
        opened.length = 0;
        const props = enrichedOf(h(MarkdownBlock, { markdown: 'See [CB-3](/issues/CB-3).' }));
        expect(props.markdown).toBe('See [CB-3](/issues/CB-3).');
        expect(props.selectable).toBe(false);
        expect(Object.keys(props.markdownStyle.linkVariants)).toContain(issuePattern(ORIGIN));
        props.onLinkPress({ url: `${ORIGIN}/issues/CB-3` });
        expect(opened).toEqual([{ href: `${ORIGIN}/issues/CB-3`, how: { app: true } }]);
    });

    it("hands a tapped link to the caller's onLink instead, when it gives one", () => {
        opened.length = 0;
        const onLink = vi.fn();
        enrichedOf(h(MarkdownBlock, { markdown: 'x', onLink })).onLinkPress({ url: 'https://example.com/a' });
        expect(onLink).toHaveBeenCalledWith('https://example.com/a');
        expect(opened).toEqual([]);
    });

    it('draws the same as MarkdownView given the workspace origin', () => {
        const block = enrichedOf(h(MarkdownBlock, { markdown: 'x', surface: 'own', selectable: true }));
        const view = enrichedOf(
            h(MarkdownView, {
                markdown: 'x',
                origin: ORIGIN,
                onLink: () => undefined,
                surface: 'own',
                selectable: true,
            }),
        );
        expect(view.markdownStyle).toEqual(block.markdownStyle);
        expect(view.selectable).toBe(true);
        // A person's bubble keeps its colors (CB-415): its style isn't the plain reply's.
        const plain = enrichedOf(h(MarkdownView, { markdown: 'x', origin: ORIGIN, onLink: () => undefined }));
        expect(view.markdownStyle).not.toEqual(plain.markdownStyle);
    });
});

describe('MarkdownView: no workspace (the Factory app)', () => {
    it('renders where no workspace exists, with the link handling the caller gives', () => {
        opened.length = 0;
        scope.workspace = false;
        try {
            // A workspace hook here would throw, as it does outside a workspace's providers.
            expect(() => noWorkspace()).toThrow('no workspace here');
            const onLink = vi.fn();
            const props = enrichedOf(
                h(MarkdownView, { markdown: '**Done.** [PR](https://github.com/x/y/pull/1)', origin: null, onLink }),
            );
            expect(props.markdown).toBe('**Done.** [PR](https://github.com/x/y/pull/1)');
            props.onLinkPress({ url: 'https://github.com/x/y/pull/1' });
            expect(onLink).toHaveBeenCalledWith('https://github.com/x/y/pull/1');
            expect(opened).toEqual([]);
        } finally {
            scope.workspace = true;
        }
    });

    it('chips nothing with no origin: no issue chip, no status chip (Sol r1 on #480)', () => {
        const props = enrichedOf(
            h(MarkdownView, { markdown: '[CB-3](/issues/CB-3)', origin: null, onLink: () => undefined }),
        );
        expect(props.markdownStyle.linkVariants).toEqual({});
        // The Socio chat keeps its chips.
        const chat = enrichedOf(h(MarkdownBlock, { markdown: '[CB-3](/issues/CB-3)' }));
        expect(Object.keys(chat.markdownStyle.linkVariants).length).toBeGreaterThan(1);
    });
});
