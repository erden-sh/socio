import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SpacePeopleView } from '@socio/shared/space-memory';

// A Space's person row with the app's real `ListRow` (screens/shell-parts.tsx):
// a row without a tap is one accessible element, so VoiceOver and TalkBack
// never reach the role's menu button inside it. The row itself carries the
// menu's choices as accessibility actions (the role held left out, then
// Remove), and they do what the menu does; a reader's row, or one while a
// change is out, has none. React Native's views and the primitives are host
// elements with their props as given; ListRow is not mocked.

vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        View: host('View'),
        Pressable: host('Pressable'),
        useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
    };
});

vi.mock('../../src/ui', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        AppSymbol: host('AppSymbol'),
        Banner: host('Banner'),
        Button: host('Button'),
        GroupedCard: host('GroupedCard'),
        LocalAvatar: host('LocalAvatar'),
        RowSeparator: host('RowSeparator'),
        SearchField: host('SearchField'),
        SegmentedControl: host('SegmentedControl'),
        Text: host('Text'),
        ToneTile: host('ToneTile'),
        rowMinHeight: (height: number) => ({ minHeight: height }),
        separatorInset: () => 0,
        stacksAccessory: () => false,
    };
});

vi.mock('../../src/screens/action-menu', () => ({
    ActionMenu: (props: { children: ReactNode }) => h('ActionMenu', props, props.children),
    TextPrompt: (props: Record<string, unknown>) => h('TextPrompt', props),
}));
vi.mock('../../src/screens/open-link', () => ({ useOpenLink: () => () => {} }));
vi.mock('../../src/screens/route-sheet', () => ({ useRouteSheet: () => {} }));
vi.mock('../../src/platform/session', () => ({ signInAgain: () => {} }));
vi.mock('../../src/live', () => ({
    useClientCompat: () => null,
    useSessionState: () => null,
    useSyncStatus: () => ({ reconnecting: false }),
    useVersionGate: () => null,
    useViewState: () => null,
    useWorkspaceScope: () => ({}),
    useCollections: () => ({}),
    useLiveQuery: () => ({ data: [] }),
    useSpaceSection: () => ({ value: null }),
}));
vi.mock('@react-navigation/native', () => ({ useFocusEffect: () => {}, useNavigation: () => ({}) }));
vi.mock('../../src/i18n/use-t', async () => {
    const { en: english } = await import('../helpers/words');
    return { useSay: () => (line: Parameters<typeof english>[0]) => english(line) };
});

const { PersonRowView } = await import('../../src/screens/space-settings');
const { settingsView } = await import('../../src/shell/space-settings');

const PEOPLE: SpacePeopleView = {
    spaceId: 'ops',
    membersOnly: false,
    people: [{ userId: 'u-bob', name: 'Bob', role: 'member', addedBy: 'u-ada', addedAt: 2 }],
    access: 'editor',
    candidates: [],
};

let renderer: ReactTestRenderer | null = null;
afterEach(() => {
    act(() => renderer?.unmount());
    renderer = null;
});

function draw(props: { editor: boolean; busy: boolean; onAction: (name: string) => void }) {
    act(() => {
        renderer = create(h(PersonRowView, { row: settingsView(PEOPLE, 'u-ada').people[0]!, first: true, ...props }));
    });
    return renderer!;
}

/** The element a screen reader stops on: the row's accessible host view. */
const rowElement = (shown: ReactTestRenderer): ReactTestInstance =>
    shown.root.find((node) => node.props.testID === 'space-person-u-bob' && (node.type as unknown) === 'View');

describe('a person’s row to a screen reader', () => {
    it('is one element, so the menu button inside it is unreachable, and carries the menu’s choices itself', () => {
        const onAction = vi.fn();
        const shown = draw({ editor: true, busy: false, onAction });
        const row = rowElement(shown);
        expect(row.props.accessible).toBe(true);
        expect(row.props.accessibilityLabel).toBe('Bob, Member');
        // The menu sits inside the grouped element: only the row's actions reach it.
        expect(row.findAll((node) => node.props.testID === 'space-person-menu-u-bob').length).toBeGreaterThan(0);
        expect(row.props.accessibilityActions).toEqual([
            { name: 'role:editor', label: 'Editor' },
            { name: 'remove', label: 'Remove' },
        ]);
        act(() => row.props.onAccessibilityAction({ nativeEvent: { actionName: 'role:editor' } }));
        act(() => row.props.onAccessibilityAction({ nativeEvent: { actionName: 'remove' } }));
        expect(onAction.mock.calls).toEqual([['role:editor'], ['remove']]);
    });

    it('has no actions for a reader, nor while a change is out', () => {
        for (const props of [
            { editor: false, busy: false },
            { editor: true, busy: true },
        ]) {
            const shown = draw({ ...props, onAction: () => {} });
            expect(rowElement(shown).props.accessibilityActions, JSON.stringify(props)).toBeUndefined();
            act(() => shown.unmount());
            renderer = null;
        }
    });
});
