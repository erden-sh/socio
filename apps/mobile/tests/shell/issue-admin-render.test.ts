import { createElement as h, type ReactElement, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RouteSheetContent } from '../../src/screens/route-sheet';
import type { DetailFile } from '../../src/shell/issue-detail';
import { en } from '../helpers/words';

// An issue's admin actions, rendered: Apply and Ignore, Delete issue, a
// file's trash button and a delete's question in its sheet; then the screen's
// flow (`useIssueAdmin`): Apply goes at once, a delete asks first and goes
// only on its confirm, Keep sends nothing, a deleted issue's screen goes back,
// and offline nothing is asked or sent. React Native's views and the app's
// primitives are host elements with their props as given.

vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        View: host('View'),
        Pressable: host('Pressable'),
        AccessibilityInfo: { announceForAccessibility: vi.fn() },
    };
});

vi.mock('../../src/ui', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return { AppSymbol: host('AppSymbol'), Button: host('Button'), Text: host('Text') };
});

vi.mock('../../src/i18n/use-t', async () => {
    const { en: english } = await import('../helpers/words');
    return { useSay: () => (line: Parameters<typeof english>[0]) => english(line) };
});

// The issue's own (tab) stack, as React Navigation keeps it: the Board under
// the issue. A route sheet is a root route over the tabs, so while one shows
// the issue isn't focused, though it stays the top of its stack.
const ISSUE = 'Issue-issue-1';
const stack = { index: 1, routes: [{ key: 'BoardRoot-1' }, { key: ISSUE }] };
const setStack = (keys: readonly string[]) => {
    stack.routes = keys.map((key) => ({ key }));
    stack.index = keys.length - 1;
};
const nav = {
    getState: vi.fn(() => ({ ...stack, routes: [...stack.routes] })),
    isFocused: vi.fn(() => sheet.content === null && stack.routes[stack.index]?.key === ISSUE),
    canGoBack: vi.fn(() => true),
    goBack: vi.fn(() => setStack(stack.routes.slice(0, -1).map((route) => route.key))),
    dispatch: vi.fn(),
};
vi.mock('@react-navigation/native', () => ({ useNavigation: () => nav, useRoute: () => ({ key: ISSUE }) }));

const sheet: { content: RouteSheetContent | null; dismiss: (() => void) | null } = { content: null, dismiss: null };
vi.mock('../../src/screens/route-sheet', () => ({
    useRouteSheet: (content: RouteSheetContent | null, dismiss: () => void) => {
        sheet.content = content;
        sheet.dismiss = dismiss;
    },
}));

const net = { connected: true as boolean | null };
vi.mock('../../src/platform/network', () => ({
    network: { current: async () => ({ connected: net.connected }) },
}));

const requests: string[] = [];
const answers = { status: 200, hold: null as Promise<void> | null };
const scope = {
    fetch: async (path: string, init: { method?: string } = {}) => {
        requests.push(`${init.method ?? 'GET'} ${path}`);
        await answers.hold;
        return new Response(JSON.stringify({ ok: true }), { status: answers.status });
    },
    cache: { confirm: vi.fn(async () => {}) },
    issueDetails: { put: vi.fn(async () => {}), peek: () => undefined, refreshKnown: vi.fn(async () => null) },
    scheduler: { status: () => ({ reconnecting: false }) },
};
vi.mock('../../src/live', () => ({
    useWorkspaceScope: () => scope,
}));

const { FILE_CHIP_SHRINK, FileChip } = await import('../../src/screens/issue-file-chip');
const { ConfirmBody, confirmSheet, DecideButtons, DeleteIssueButton, FileDeleteButton } =
    await import('../../src/screens/issue-admin-actions');
const { useIssueAdmin } = await import('../../src/screens/issue-admin-flow');
const { deleteIssueQuestion, deleteFileQuestion } = await import('../../src/shell/issue-admin');

let renderer: ReactTestRenderer | null = null;
afterEach(() => {
    act(() => renderer?.unmount());
    renderer = null;
});
beforeEach(() => {
    requests.length = 0;
    answers.status = 200;
    answers.hold = null;
    setStack(['BoardRoot-1', ISSUE]);
    scope.issueDetails.refreshKnown.mockClear();
    net.connected = true;
    sheet.content = null;
    nav.goBack.mockClear();
    nav.dispatch.mockClear();
    scope.cache.confirm.mockClear();
});

function render(node: ReactElement) {
    act(() => {
        renderer = create(node);
    });
    return renderer!;
}

const byId = (root: ReactTestRenderer | ReactTestInstance, testID: string) =>
    ('root' in root ? root.root : root).find((node) => node.props.testID === testID && typeof node.type === 'string');

/** Lets the flow's promises (the network read, the request, its answer) settle. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

describe('the buttons', () => {
    it('Apply and Ignore decide; both wait while a request is out', () => {
        const onDecide = vi.fn();
        const shown = render(h(DecideButtons, { busy: false, onDecide }));
        expect(byId(shown, 'issue-triage-apply').props.label).toBe('Apply');
        expect(byId(shown, 'issue-triage-ignore').props).toMatchObject({ label: 'Ignore', variant: 'ghost' });
        act(() => byId(shown, 'issue-triage-apply').props.onPress());
        act(() => byId(shown, 'issue-triage-ignore').props.onPress());
        expect(onDecide.mock.calls).toEqual([['apply'], ['ignore']]);
        act(() => shown.update(h(DecideButtons, { busy: true, onDecide })));
        expect(byId(shown, 'issue-triage-apply').props.busy).toBe(true);
        expect(byId(shown, 'issue-triage-ignore').props.disabled).toBe(true);
    });

    it('Delete issue is destructive, in the web’s words', () => {
        const onPress = vi.fn();
        const shown = render(h(DeleteIssueButton, { busy: false, onPress }));
        expect(byId(shown, 'issue-delete').props).toMatchObject({ label: 'Delete issue', variant: 'destructive' });
        act(() => byId(shown, 'issue-delete').props.onPress());
        expect(onPress).toHaveBeenCalledOnce();
    });

    it('a file’s trash button names the file', () => {
        const onPress = vi.fn();
        const shown = render(h(FileDeleteButton, { id: 'a1', name: 'shot.png', disabled: false, onPress }));
        const button = byId(shown, 'issue-file-delete-a1');
        expect(button.props).toMatchObject({ accessibilityRole: 'button', accessibilityLabel: 'Delete shot.png' });
        act(() => button.props.onPress());
        expect(onPress).toHaveBeenCalledOnce();
    });
});

describe('a delete’s question', () => {
    it('says the web’s warning, the destructive answer, then Keep', () => {
        const onConfirm = vi.fn();
        const onKeep = vi.fn();
        const content = confirmSheet({
            question: deleteIssueQuestion('CB-12'),
            say: en,
            busy: false,
            onConfirm,
            onKeep,
            testID: 'issue-delete-sheet',
        });
        expect(content.title).toBe('Delete CB-12');
        const shown = render(h('Root', null, content.body));
        expect(byId(shown, 'issue-delete-sheet-message').props.children).toMatch(/^Delete CB-12 with its comments/);
        expect(byId(shown, 'issue-delete-sheet-confirm').props).toMatchObject({
            label: 'Delete CB-12',
            variant: 'destructive',
        });
        expect(byId(shown, 'issue-delete-sheet-keep').props.label).toBe('Keep');
        act(() => byId(shown, 'issue-delete-sheet-keep').props.onPress());
        act(() => byId(shown, 'issue-delete-sheet-confirm').props.onPress());
        expect(onKeep).toHaveBeenCalledOnce();
        expect(onConfirm).toHaveBeenCalledOnce();
    });

    it('a file’s has no warning line, and Keep waits while the delete is out', () => {
        const shown = render(
            h(ConfirmBody, {
                question: deleteFileQuestion('shot.png'),
                busy: true,
                onConfirm: () => {},
                onKeep: () => {},
                testID: 's',
            }),
        );
        expect(() => byId(shown, 's-message')).toThrow();
        expect(byId(shown, 's-confirm').props).toMatchObject({ label: 'Delete shot.png', busy: true });
        expect(byId(shown, 's-keep').props.disabled).toBe(true);
    });
});

describe('the screen’s flow', () => {
    let admin: ReturnType<typeof useIssueAdmin>;
    function Probe() {
        admin = useIssueAdmin({ issueKey: '12', number: 12, label: 'CB-12' });
        return null;
    }
    const pressInSheet = (testID: string) => {
        let shown: ReactTestRenderer | null = null;
        act(() => {
            shown = create(h('Root', null, sheet.content!.body));
        });
        act(() => byId(shown!, testID).props.onPress());
        act(() => shown!.unmount());
    };

    it('applies the proposal at once and says so', async () => {
        render(h(Probe));
        act(() => admin.decide('apply'));
        await settle();
        expect(requests).toEqual(['POST /api/issues/12/triage/apply']);
        expect(admin.busy).toBe(false);
        expect(admin.notice?.place).toBe('triage');
        expect(en(admin.notice!.line)).toBe('Triage proposal applied');
    });

    it('asks before deleting the issue; Keep sends nothing', async () => {
        render(h(Probe));
        act(() => admin.askDeleteIssue());
        await settle();
        expect(sheet.content?.title).toBe('Delete CB-12');
        expect(requests).toEqual([]);
        pressInSheet('issue-delete-sheet-keep');
        expect(sheet.content).toBeNull();
        expect(requests).toEqual([]);
    });

    it('deletes on the confirm, takes the Board row out and goes back', async () => {
        render(h(Probe));
        act(() => admin.askDeleteIssue());
        await settle();
        pressInSheet('issue-delete-sheet-confirm');
        await settle();
        expect(requests).toEqual(['DELETE /api/issues/12']);
        expect(scope.cache.confirm).toHaveBeenCalledWith({ collection: 'issues', scope: '', key: '12', deleted: true });
        expect(nav.goBack).toHaveBeenCalledOnce();
        expect(scope.issueDetails.refreshKnown).toHaveBeenCalledWith('12');
        expect(sheet.content).toBeNull();
        expect(en(admin.notice!.line)).toBe('Deleted CB-12');
    });

    it('opens the Board when nothing is under the deleted issue', async () => {
        setStack([ISSUE]);
        render(h(Probe));
        act(() => admin.askDeleteIssue());
        await settle();
        pressInSheet('issue-delete-sheet-confirm');
        await settle();
        expect(nav.goBack).not.toHaveBeenCalled();
        expect(nav.dispatch).toHaveBeenCalledWith({ type: 'NAVIGATE', payload: { name: 'Board' } });
    });

    /** Holds the server's answer until the returned function lets it go. */
    const holdAnswer = () => {
        let release = () => {};
        answers.hold = new Promise<void>((resolve) => {
            release = resolve;
        });
        return release;
    };

    it('goes back from the issue though the question’s sheet held the focus', async () => {
        const release = holdAnswer();
        render(h(Probe));
        act(() => admin.askDeleteIssue());
        await settle();
        pressInSheet('issue-delete-sheet-confirm');
        await settle();
        // The sheet is still up as the answer comes: the issue isn't focused.
        expect(sheet.content).not.toBeNull();
        expect(nav.isFocused()).toBe(false);
        release();
        await settle();
        expect(nav.goBack).toHaveBeenCalledOnce();
        expect(stack.routes.map((route) => route.key)).toEqual(['BoardRoot-1']);
        expect(sheet.content).toBeNull();
    });

    it('leaves the person where they went when the answer comes after Back', async () => {
        const release = holdAnswer();
        render(h(Probe));
        act(() => admin.askDeleteIssue());
        await settle();
        pressInSheet('issue-delete-sheet-confirm');
        await settle();
        expect(requests).toEqual(['DELETE /api/issues/12']);
        // A swipe closes the sheet, then Back to the Board: the issue's screen goes.
        act(() => sheet.dismiss!());
        setStack(['BoardRoot-1']);
        act(() => renderer!.unmount());
        renderer = null;
        release();
        await settle();
        expect(nav.goBack).not.toHaveBeenCalled();
        expect(nav.dispatch).not.toHaveBeenCalled();
        expect(stack.routes.map((route) => route.key)).toEqual(['BoardRoot-1']);
        // The issue still leaves the Board, and its held copy is read again.
        expect(scope.cache.confirm).toHaveBeenCalledWith({ collection: 'issues', scope: '', key: '12', deleted: true });
        expect(scope.issueDetails.refreshKnown).toHaveBeenCalledWith('12');
    });

    it('leaves the page the person pushed over the issue as the answer comes', async () => {
        const release = holdAnswer();
        render(h(Probe));
        act(() => admin.askDeleteIssue());
        await settle();
        pressInSheet('issue-delete-sheet-confirm');
        await settle();
        // The sheet swiped away, then a linked issue opened in the same tab.
        act(() => sheet.dismiss!());
        setStack(['BoardRoot-1', ISSUE, 'Issue-issue-2']);
        release();
        await settle();
        expect(nav.goBack).not.toHaveBeenCalled();
        expect(nav.dispatch).not.toHaveBeenCalled();
        expect(stack.routes.map((route) => route.key)).toEqual(['BoardRoot-1', ISSUE, 'Issue-issue-2']);
        expect(scope.cache.confirm).toHaveBeenCalledWith({ collection: 'issues', scope: '', key: '12', deleted: true });
        expect(scope.issueDetails.refreshKnown).toHaveBeenCalledWith('12');
        expect(en(admin.notice!.line)).toBe('Deleted CB-12');
    });

    it('stays on a refused delete and says it couldn’t', async () => {
        answers.status = 403;
        render(h(Probe));
        act(() => admin.askDeleteIssue());
        await settle();
        pressInSheet('issue-delete-sheet-confirm');
        await settle();
        expect(nav.goBack).not.toHaveBeenCalled();
        expect(scope.cache.confirm).not.toHaveBeenCalled();
        expect(admin.notice).toMatchObject({ place: 'delete' });
        expect(en(admin.notice!.line)).toBe('Could not delete the issue.');
    });

    it('asks before deleting a file, then deletes it', async () => {
        render(h(Probe));
        act(() => admin.askDeleteFile({ id: 'a1', name: 'shot.png' }));
        await settle();
        expect(sheet.content?.title).toBe('Delete shot.png');
        pressInSheet('issue-file-delete-sheet-confirm');
        await settle();
        expect(requests).toEqual(['DELETE /api/issue-attachments/a1']);
        expect(admin.notice).toBeNull();
        expect(nav.goBack).not.toHaveBeenCalled();
    });

    it('offline asks nothing and sends nothing', async () => {
        net.connected = false;
        render(h(Probe));
        act(() => admin.askDeleteIssue());
        await settle();
        expect(sheet.content).toBeNull();
        expect(admin.notice).toEqual({ place: 'delete', line: 'Needs a connection' });
        act(() => admin.decide('ignore'));
        await settle();
        expect(requests).toEqual([]);
        expect(admin.notice).toEqual({ place: 'triage', line: 'Needs a connection' });
    });
});

describe('a file’s chip', () => {
    const longName = `${'quarterly-report-with-a-very-long-name-'.repeat(4)}final.pdf`;
    const file: DetailFile = {
        id: 'f1',
        name: longName,
        mediaType: 'application/pdf',
        picture: false,
        pending: null,
        canDelete: true,
        accessibilityLabel: longName,
    };
    const chip = (canDelete: boolean) =>
        render(h(FileChip, { file: { ...file, canDelete }, busy: false, onOpen: () => {}, onDelete: () => {} }));

    it('shrinks for a long name and keeps the trash button its room', () => {
        const shown = chip(true);
        const row = byId(shown, 'issue-file-row-f1');
        expect(row.props.className).toContain('flex-row');
        expect(row.props.className).toContain('gap-1');
        expect(row.props.className).toContain('max-w-full');
        const tile = byId(shown, 'issue-file-f1');
        expect(tile.props.style).toEqual({ flexShrink: 1, minWidth: 0 });
        expect(FILE_CHIP_SHRINK).toEqual({ flexShrink: 1, minWidth: 0 });
        expect(tile.props.className).not.toContain('max-w-full');
        const name = byId(shown, 'issue-file-name-f1');
        expect(name.props.numberOfLines).toBe(1);
        expect(name.props.children).toBe(longName);
        // The name's column gives way too, so the text truncates, not the row.
        let column = name.parent;
        while (column !== null && (column.type as unknown) !== 'View') {
            column = column.parent;
        }
        expect(column?.props.style).toEqual({ flexShrink: 1, minWidth: 0 });
        const trash = byId(shown, 'issue-file-delete-f1');
        expect(trash.props.style).toMatchObject({ flexShrink: 0 });
        // The trash button follows the tile on the row.
        const children = row.children.filter((node) => typeof node !== 'string') as ReactTestInstance[];
        expect(children).toHaveLength(2);
        expect(byId(children[0]!, 'issue-file-f1')).toBe(tile);
        expect(byId(children[1]!, 'issue-file-delete-f1')).toBe(trash);
    });

    it('has no trash button for someone who may not delete the file', () => {
        const shown = chip(false);
        expect(shown.root.findAll((node) => node.props.testID === 'issue-file-delete-f1')).toEqual([]);
        expect(byId(shown, 'issue-file-f1').props.style).toEqual({ flexShrink: 1, minWidth: 0 });
    });
});
