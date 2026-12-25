import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createFixtureBroker } from '../../src/factory/dev/fixture-broker';
import {
    forgetImages,
    imageFailure,
    KEPT_CHARS,
    keptImage,
    keptSize,
    readImage,
} from '../../src/factory/transcript-images';
import {
    IMAGE_CANT_SHOW,
    IMAGE_TOO_LARGE,
    THUMB_MAX,
    thumbSize,
    transcriptRows,
} from '../../src/factory/transcript-view';
import { loadTranscriptImage, readTranscript } from '../../src/net/factory/transcript';
import { BrokerError, type BrokerConnection } from '../../src/net/factory/waiting';

// A session's pictures (socio-plugins#284, 5832 feedback: images didn't show): the broker's image items,
// their rows, thumbnails sized from the picture, each read once it is drawn and kept in memory only, and
// a plain line where the broker won't give one or can't read it.

const NOW = Date.UTC(2026, 11, 25, 9, 41);
const ICON = '120.900.0123456789abcdef.0';
const HUGE = '480.2000000.0123456789abcdef.0';

const navigate = vi.fn();
const goBack = vi.fn();
const reads: string[] = [];
const fixture = createFixtureBroker(() => NOW);
/** The fixture broker, counting each picture read. */
const broker: BrokerConnection = {
    ...fixture,
    fetch: (input, init) => {
        if (input.includes('/api/session/image')) {
            reads.push(new URL(input).searchParams.get('image') ?? '');
        }
        return fixture.fetch(input, init);
    },
};
const current: { connection: BrokerConnection | null } = { connection: broker };

vi.mock('react-native', () => ({
    Linking: { openURL: vi.fn() },
    View: (props: Record<string, unknown>) => h('view', props),
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
}));
vi.mock('expo-image', () => ({ Image: (props: Record<string, unknown>) => h('picture', props) }));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({ navigate, goBack }) }));
vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
vi.mock('../../src/chat/image-viewer', () => ({
    fittedSize: (room: { width: number; height: number }) => ({ width: room.width, height: room.width }),
}));
vi.mock('../../src/factory/connection', () => ({ useConnection: () => current.connection }));
vi.mock('../../src/ui', () => ({
    AppSymbol: () => h('symbol'),
    Text: ({ children, ...props }: { children: ReactNode }) => h('text', props, children),
}));
// The transcript's other parts, which the row view also draws: not under test here.
vi.mock('../../src/screens/chat-markdown', () => ({ MarkdownView: () => h('markdown') }));
vi.mock('../../src/theme/native-colors', () => ({ useToneColor: () => '#fff' }));
vi.mock('../../src/factory/phone-ui', () => ({
    TapImage: ({ children, ...props }: { children: ReactNode }) => h('tap-image', props, children),
    FactoryButton: (props: Record<string, unknown>) => h('button', props),
    TapRow: ({ children }: { children: ReactNode }) => h('tap-row', null, children),
}));

const { TranscriptImageRow } = await import('../../src/factory/transcript-image');
const { TranscriptImageViewer } = await import('../../src/factory/transcript-image-viewer');

const page = (items: readonly Record<string, unknown>[]) =>
    readTranscript({ session: 's-1', name: 'x', state: 'idle', since: null, items, next: 'n', prev: null, now: NOW });
const picture = (fields: Record<string, unknown>) => ({
    id: `p${Math.random()}`,
    ts: 1,
    kind: 'image',
    from: 'user',
    tool_use_id: null,
    image: ICON,
    media_type: 'image/png',
    width: 240,
    height: 160,
    bytes: 1625,
    too_large: false,
    ...fields,
});

afterEach(() => {
    forgetImages();
    reads.length = 0;
    navigate.mockClear();
    goBack.mockClear();
    current.connection = broker;
});

describe("the broker's image items", () => {
    it('reads one as the app needs it, and leaves nothing of it unreadable', () => {
        const read = page([picture({ id: 'a', from: 'tool', tool_use_id: 'toolu_1' })]);
        expect(read.unreadable).toBe(0);
        expect(read.items).toEqual([
            {
                id: 'a',
                at: 1000,
                kind: 'image',
                from: 'tool',
                toolUseId: 'toolu_1',
                image: ICON,
                mediaType: 'image/png',
                width: 240,
                height: 160,
                bytes: 1625,
                tooLarge: false,
            },
        ]);
    });

    it("can't show one of another type or source, or with no size it read", () => {
        const [odd, none, sizeless] = page([
            picture({ media_type: 'image/tiff' }),
            picture({ image: null, media_type: null }),
            picture({ width: null, height: null }),
        ]).items;
        expect(odd).toMatchObject({ image: null, mediaType: null });
        expect(none).toMatchObject({ image: null });
        expect(sizeless).toMatchObject({ image: ICON, width: null, height: null });
    });

    it("puts a tool's pictures under its call's card, and the person's where they are", () => {
        const rows = transcriptRows(
            page([
                { id: 'u', ts: 1, kind: 'user', text: 'Look', more: false },
                picture({ id: 'mine' }),
                { id: 'c1', ts: 1, kind: 'tool', name: 'Read', input: '{"file_path":"/a.png"}', tool_use_id: 't1' },
                { id: 'r1', ts: 1, kind: 'tool-result', tool_use_id: 't1', text: '[image]' },
                picture({ id: 'shot', from: 'tool', tool_use_id: 't1' }),
                { id: 'c2', ts: 1, kind: 'tool', name: 'Read', input: '{"file_path":"/b.ts"}', tool_use_id: 't2' },
                { id: 'r2', ts: 1, kind: 'tool-result', tool_use_id: 't2', text: 'code' },
                { id: 'a', ts: 1, kind: 'assistant', text: 'Seen', more: false },
            ]).items,
        );
        expect(rows.map((row) => (row.kind === 'image' ? `image ${row.who} ${row.key}` : row.kind))).toEqual([
            'message',
            'image user mine',
            // Both reads stay one card; the picture comes after it.
            'tools',
            'image tool shot',
            'message',
        ]);
    });
});

describe("a tool's picture by its call (Sol r1 on #483)", () => {
    it('goes under the card of the call that returned it, when calls of another kind came between', () => {
        const rows = transcriptRows(
            page([
                { id: 'c1', ts: 1, kind: 'tool', name: 'Read', input: '{"file_path":"/a.png"}', tool_use_id: 't1' },
                { id: 'c2', ts: 1, kind: 'tool', name: 'Bash', input: '{"command":"pwd"}', tool_use_id: 't2' },
                { id: 'r1', ts: 1, kind: 'tool-result', tool_use_id: 't1', text: '[image]' },
                picture({ id: 'shot', from: 'tool', tool_use_id: 't1' }),
                { id: 'r2', ts: 1, kind: 'tool-result', tool_use_id: 't2', text: '/home' },
                { id: 'a', ts: 1, kind: 'assistant', text: 'Seen', more: false },
            ]).items,
        );
        expect(
            rows.map((row) =>
                row.kind === 'tools'
                    ? `tools ${row.group.title}`
                    : row.kind === 'image'
                      ? `image ${row.key}`
                      : row.kind,
            ),
        ).toEqual(['tools Read a file', 'image shot', 'tools Ran a command', 'message']);
    });

    it("stays where it is when its call isn't on the pages read", () => {
        const rows = transcriptRows(
            page([
                { id: 'u', ts: 1, kind: 'user', text: 'Go', more: false },
                picture({ id: 'stray', from: 'tool', tool_use_id: 't-elsewhere' }),
            ]).items,
        );
        expect(rows.map((row) => row.kind)).toEqual(['message', 'image']);
    });
});

describe('a thumbnail', () => {
    it("keeps the picture's aspect, its longer side at most the thumbnail's, never wider than the room", () => {
        expect(thumbSize(240, 160, 273)).toEqual({ width: 240, height: 160 });
        expect(thumbSize(3024, 4032, 273)).toEqual({ width: 180, height: THUMB_MAX });
        expect(thumbSize(4000, 1000, 200)).toEqual({ width: 200, height: 50 });
        // Never larger than the picture itself.
        expect(thumbSize(40, 30, 273)).toEqual({ width: 40, height: 30 });
        // No size read: a square.
        expect(thumbSize(null, null, 273)).toEqual({ width: 160, height: 160 });
    });
});

describe('reading a picture', () => {
    it("gets its bytes as a data URI, and refuses what isn't a picture", async () => {
        await expect(loadTranscriptImage(broker, 's-1', ICON)).resolves.toMatch(/^data:image\/png;base64,iVBORw0KGgo/);
        const answer = (body: unknown): BrokerConnection => ({
            ...broker,
            fetch: () => Promise.resolve(Response.json(body)),
        });
        await expect(
            loadTranscriptImage(answer({ media_type: 'text/html', data: 'PGI+' }), 's-1', ICON),
        ).rejects.toThrow(TypeError);
        await expect(
            loadTranscriptImage(answer({ media_type: 'image/png', data: 'not base64!' }), 's-1', ICON),
        ).rejects.toThrow(TypeError);
    });

    it('reads each picture once, however many ask, and keeps it in memory', async () => {
        const [a, b] = await Promise.all([readImage(broker, 's-1', ICON), readImage(broker, 's-1', ICON)]);
        expect(a).toBe(b);
        await readImage(broker, 's-1', ICON);
        expect(reads).toEqual([ICON]);
        expect(keptImage('s-1', ICON)).toBe(a);
        // Another session's picture of the same id is its own.
        expect(keptImage('s-2', ICON)).toBe(null);
    });

    it('lets the least recently shown go once the kept pictures pass their budget', async () => {
        const big = 'A'.repeat(Math.floor(KEPT_CHARS / 2.5));
        const sized: BrokerConnection = {
            ...broker,
            fetch: () => Promise.resolve(Response.json({ media_type: 'image/png', data: big })),
        };
        await readImage(sized, 's-1', 'one');
        await readImage(sized, 's-1', 'two');
        keptImage('s-1', 'one'); // shown again: now the newest
        await readImage(sized, 's-1', 'three');
        expect(keptImage('s-1', 'two')).toBe(null);
        expect(keptImage('s-1', 'one')).not.toBe(null);
        expect(keptImage('s-1', 'three')).not.toBe(null);
        expect(keptSize().chars).toBeLessThanOrEqual(KEPT_CHARS);
    });

    it("says too large for the broker's 413, and can't be shown for anything else", () => {
        expect(imageFailure(new BrokerError(413, 'image too large to show'))).toBe('too-large');
        expect(imageFailure(new BrokerError(404, 'no such image in this session'))).toBe('failed');
        expect(imageFailure(new TypeError('x'))).toBe('failed');
    });
});

describe("a picture's row", () => {
    const rowOf = (fields: Partial<Record<string, unknown>> = {}) => ({
        kind: 'image' as const,
        key: 'p1',
        who: 'tool' as 'tool' | 'user',
        image: ICON as string | null,
        width: 240 as number | null,
        height: 160 as number | null,
        tooLarge: false,
        ...fields,
    });
    async function draw(row: ReturnType<typeof rowOf>, session = 's-1') {
        let tree!: ReactTestRenderer;
        await act(async () => {
            tree = create(h(TranscriptImageRow, { row, session }));
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        return tree;
    }
    const lineOf = (tree: ReactTestRenderer) =>
        tree.root.findAll((node) => (node.type as unknown) === 'text').map((node) => node.props.children);

    it('reads its picture once drawn and shows it at its size; a tap shows it whole', async () => {
        const tree = await draw(rowOf());
        const tap = tree.root.find((node) => (node.type as unknown) === 'tap-image');
        expect(tap.props.size).toEqual({ width: 240, height: 160 });
        expect(tap.props.end).toBe(false);
        const shown = tree.root.find((node) => (node.type as unknown) === 'picture');
        expect(String(shown.props.source.uri)).toMatch(/^data:image\/png;base64,/);
        // Kept in memory only: expo-image writes nothing to its disk cache.
        expect(shown.props.cachePolicy).toBe('none');
        act(() => tap.props.onPress());
        expect(navigate).toHaveBeenCalledWith('TranscriptImage', {
            session: 's-1',
            image: ICON,
            width: 240,
            height: 160,
        });
        expect(reads).toEqual([ICON]);
        // Drawn again (scrolled back), it doesn't read the picture again.
        await draw(rowOf());
        expect(reads).toEqual([ICON]);
    });

    it("sits on the person's side when it is theirs", async () => {
        const tree = await draw(rowOf({ who: 'user' }));
        expect(tree.root.find((node) => (node.type as unknown) === 'tap-image').props.end).toBe(true);
    });

    it('says the picture is too large, without asking for it', async () => {
        const tree = await draw(rowOf({ image: HUGE, tooLarge: true }));
        expect(lineOf(tree)).toEqual([IMAGE_TOO_LARGE]);
        expect(reads).toEqual([]);
    });

    it("says too large when the broker answers 413, and can't be shown when it can't be read", async () => {
        expect(lineOf(await draw(rowOf({ image: HUGE }), 's-4'))).toEqual([IMAGE_TOO_LARGE]);
        expect(lineOf(await draw(rowOf({ key: 'p2', image: 'gone' })))).toEqual([IMAGE_CANT_SHOW]);
        expect(lineOf(await draw(rowOf({ key: 'p3', image: null })))).toEqual([IMAGE_CANT_SHOW]);
        expect(IMAGE_TOO_LARGE).toBe('Image too large to show');
        expect(IMAGE_CANT_SHOW).toBe("Image can't be shown");
    });

    it("says can't be shown when the bytes don't draw, and stops being a target (Sol r1 on #483)", async () => {
        const tree = await draw(rowOf());
        const shown = tree.root.find((node) => (node.type as unknown) === 'picture');
        act(() => shown.props.onError({ error: 'decode failed' }));
        expect(lineOf(tree)).toEqual([IMAGE_CANT_SHOW]);
        expect(tree.root.findAll((node) => (node.type as unknown) === 'tap-image')).toHaveLength(0);
    });

    it('starts afresh when another picture takes its row (a reset), never keeping the old one (Sol r1 on #483)', async () => {
        const { TranscriptRowView } = await import('../../src/factory/transcript-parts');
        let tree!: ReactTestRenderer;
        const at = (image: string) =>
            h(TranscriptRowView, { row: rowOf({ image }), session: 's-1', onOpenTools: () => {} });
        await act(async () => {
            tree = create(at(ICON));
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(String(tree.root.find((node) => (node.type as unknown) === 'picture').props.source.uri)).toMatch(
            /^data:/,
        );
        await act(async () => {
            tree.update(at('gone'));
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(tree.root.findAll((node) => (node.type as unknown) === 'picture')).toHaveLength(0);
        expect(lineOf(tree)).toEqual([IMAGE_CANT_SHOW]);
        expect(reads).toEqual([ICON, 'gone']);
    });

    it('waits, tap off, while there is no connection', async () => {
        current.connection = null;
        const tree = await draw(rowOf());
        expect(tree.root.find((node) => (node.type as unknown) === 'tap-image').props.onPress).toBe(null);
        expect(reads).toEqual([]);
    });
});

describe('the picture, whole', () => {
    const at = (session: string, image: string) =>
        h(TranscriptImageViewer, { route: { params: { session, image, width: 240, height: 160 } } } as never);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    const pictures = (tree: ReactTestRenderer) => tree.root.findAll((node) => (node.type as unknown) === 'picture');
    const lines = (tree: ReactTestRenderer) =>
        tree.root.findAll((node) => (node.type as unknown) === 'text').map((node) => node.props.children);

    it('shows it on its own page, and Close goes back', async () => {
        let tree!: ReactTestRenderer;
        await act(async () => {
            tree = create(at('s-1', ICON));
            await settle();
        });
        expect(String(pictures(tree)[0]!.props.source.uri)).toMatch(/^data:image\/png;base64,/);
        expect(pictures(tree)[0]!.props.cachePolicy).toBe('none');
        act(() => tree.root.find((node) => node.props.testID === 'transcript-image-close').props.onPress());
        expect(goBack).toHaveBeenCalled();
    });

    it('starts afresh for another picture, never showing the one before (Sol r1 on #483)', async () => {
        let tree!: ReactTestRenderer;
        await act(async () => {
            tree = create(at('s-1', ICON));
            await settle();
        });
        await act(async () => {
            tree.update(at('s-1', 'gone'));
            await settle();
        });
        expect(pictures(tree)).toHaveLength(0);
        expect(lines(tree)).toEqual([IMAGE_CANT_SHOW]);
    });

    it("says can't be shown when the bytes don't draw (Sol r1 on #483)", async () => {
        let tree!: ReactTestRenderer;
        await act(async () => {
            tree = create(at('s-1', ICON));
            await settle();
        });
        act(() => pictures(tree)[0]!.props.onError({ error: 'decode failed' }));
        expect(pictures(tree)).toHaveLength(0);
        expect(lines(tree)).toEqual([IMAGE_CANT_SHOW]);
    });

    it("says too large for the broker's 413", async () => {
        let tree!: ReactTestRenderer;
        await act(async () => {
            tree = create(at('s-4', HUGE));
            await settle();
        });
        expect(lines(tree)).toEqual([IMAGE_TOO_LARGE]);
    });
});
