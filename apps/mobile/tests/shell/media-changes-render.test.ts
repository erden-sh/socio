import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MediaItem } from '@socio/shared/media-types';

import type { PickedFile } from '../../src/sync/attachments';
import type { MediaChanges, MediaUploadsState } from '../../src/sync/media-changes';

// Media's changes, rendered (src/screens/media-changes.tsx, socio-140): the
// bar's Upload menu, New folder and the open folder's ⋯ for everyone; offline
// every action says it needs a connection and sends nothing; a file's Delete
// (its accessibility action) asks in the system's alert in the web's words,
// Cancel first, and only Delete sends; the uploads' line with Cancel, a failed
// one with Try again and Dismiss, each said with its hint; nothing announced
// but through `announce`. React Native's views and the app's primitives are
// host elements; the words are en-US's; the changes are a fake.

const alerts: { title: string; message?: string; buttons: { text: string; style?: string; onPress?: () => void }[] }[] =
    [];
const announced: string[] = [];
vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        View: host('View'),
        ActivityIndicator: host('ActivityIndicator'),
        Alert: {
            alert: (title: string, message?: string, buttons: (typeof alerts)[number]['buttons'] = []) =>
                alerts.push({ title, ...(message === undefined ? {} : { message }), buttons }),
        },
        Linking: { openSettings: vi.fn() },
        AccessibilityInfo: { announceForAccessibility: vi.fn() },
    };
});
vi.mock('../../src/ui/announce', () => ({
    announce: (text: string) => {
        announced.push(text);
        return true;
    },
}));
vi.mock('../../src/ui', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return { Button: host('Button'), Text: host('Text') };
});
vi.mock('../../src/screens/action-menu', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return { TextPrompt: host('TextPrompt'), UndoToast: host('UndoToast') };
});
vi.mock('../../src/i18n/use-t', async () => {
    const { en } = await import('../helpers/words');
    return { useSay: () => en };
});
// A page pushed in a stack, [root, this page], unless a case runs the real React Navigation core.
const navigation = {
    dispatch: vi.fn(),
    goBack: vi.fn(),
    canGoBack: () => true,
    isFocused: () => true,
    getState: () => ({ key: 'stack', index: 1, routes: [{ key: 'root' }, { key: 'media-page' }] }),
};
const realNavigation = vi.hoisted(() => ({ on: false }));
vi.mock('@react-navigation/native', async () => {
    const { navigationCore } = await import('../helpers/navigation-core');
    const core = navigationCore as unknown as { useNavigation: () => unknown; useRoute: () => unknown };
    return {
        useNavigation: () => (realNavigation.on ? core.useNavigation() : navigation),
        useRoute: () => (realNavigation.on ? core.useRoute() : { key: 'media-page', name: 'Media' }),
    };
});

const picks: { files: PickedFile[] } = { files: [] };
const pick = vi.fn(async () => ({ kind: 'picked' as const, files: picks.files }));
vi.mock('../../src/platform/pickers', () => ({ pick: () => pick(), clearPickerCache: vi.fn() }));

const status = { reconnecting: false };
const listeners = new Set<() => void>();
let uploads: MediaUploadsState = { uploads: [], done: 0, total: 0, notice: null };
const setUploads = (next: MediaUploadsState) => {
    uploads = next;
    listeners.forEach((listener) => listener());
};
const changes = {
    uploads: () => uploads,
    hidden: () => ({ ids: new Set<string>(), folders: [] }),
    seq: () => 0,
    beginRead: () => ({ seq: 0, end: () => {} }),
    version: () => 0,
    hiddenSince: () => ({ ids: new Set<string>(), folders: [] }),
    subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
    },
    upload: vi.fn(async (_folder: string, files: readonly PickedFile[]) => ({
        queued: files.length,
        tooBig: [],
        notCopied: [],
    })),
    cancel: vi.fn(),
    retry: vi.fn(),
    dismiss: vi.fn(),
    clearNotice: vi.fn(),
    createFolder: vi.fn(async (path: string) => ({ outcome: 'done' as const, value: { path } })),
    deleteFile: vi.fn(async () => ({ outcome: 'done' as const, value: null })),
    deleteFolder: vi.fn(async () => ({ outcome: 'done' as const, value: { deleted: 2 } })),
    close: vi.fn(async () => {}),
} satisfies MediaChanges;
vi.mock('../../src/live', () => ({
    // The actions read the connection as they submit, not as last drawn.
    useWorkspaceScope: () => ({ mediaChanges: changes, scheduler: { status: () => status } }),
}));

const { MediaUploads, useMediaActions } = await import('../../src/screens/media-changes');

const file: MediaItem = {
    id: 'f1',
    path: 'notes.txt',
    name: 'notes.txt',
    folder: '',
    size: 3,
    mediaType: 'text/plain',
    kind: 'text',
    createdAt: 1,
    updatedAt: 2,
    createdByDotId: null,
    dotName: null,
    attachments: [],
};

let actions: ReturnType<typeof useMediaActions>;
function Harness({ folder }: { folder: string }) {
    actions = useMediaActions(folder, 100);
    return h('View', null, actions.element, h(MediaUploads, { fileMaxBytes: 100, onRetry: actions.retry }));
}

const rendered: ReactTestRenderer[] = [];
afterEach(() => {
    for (const renderer of rendered.splice(0)) {
        act(() => renderer.unmount());
    }
});
beforeEach(() => {
    alerts.length = 0;
    announced.length = 0;
    status.reconnecting = false;
    picks.files = [];
    uploads = { uploads: [], done: 0, total: 0, notice: null };
    vi.clearAllMocks();
    realNavigation.on = false;
});

const settle = () => act(async () => {});

async function render(folder = '') {
    let renderer!: ReactTestRenderer;
    await act(async () => {
        renderer = create(h(Harness, { folder }));
    });
    rendered.push(renderer);
    const all = (type: string) => renderer.root.findAll((node) => node.type === type);
    const byId = (id: string) => renderer.root.find((node) => node.props.testID === id);
    const bar = (id: string) =>
        actions.bar.find((item) => item.id === id) as unknown as {
            onPress: () => void;
            label: string;
            menu?: { actions: { name: string; label: string }[]; onAction: (name: string) => void };
        };
    return { renderer, all, byId, bar };
}

describe('the bar', () => {
    it('offers Upload and New folder everywhere, and Folder actions inside a folder', async () => {
        const root = await render('');
        expect(actions.bar.map((item) => [item.id, (item as { label?: string }).label])).toEqual([
            ['media-new-folder', 'New folder'],
            ['media-upload', 'Upload files'],
        ]);
        expect(root.bar('media-upload').menu!.actions.map((action) => action.label)).toEqual([
            'Photos',
            'Camera',
            'Files',
        ]);
        await render('reports/');
        expect(actions.bar.map((item) => item.id)).toEqual([
            'media-new-folder',
            'media-upload',
            'media-folder-actions',
        ]);
    });

    it('offline, says it needs a connection and opens nothing', async () => {
        status.reconnecting = true;
        const s = await render('reports/');
        await act(async () => s.bar('media-upload').menu!.onAction('photos'));
        await act(async () => s.bar('media-new-folder').onPress());
        await act(async () => s.bar('media-folder-actions').menu!.onAction('delete-folder'));
        await act(async () => actions.fileMenu(file).onAccessibilityAction('delete'));
        expect(pick).not.toHaveBeenCalled();
        expect(s.all('TextPrompt')).toHaveLength(0);
        expect(alerts).toEqual([]);
        expect(s.all('UndoToast').map((node) => node.props.text)).toEqual(['Changing your files needs a connection.']);
        expect(changes.deleteFile).not.toHaveBeenCalled();
        expect(changes.deleteFolder).not.toHaveBeenCalled();
    });

    it('offline by the time a question is answered, or a pick comes back, sends nothing and says so', async () => {
        const s = await render('reports/');
        await act(async () => actions.fileMenu(file).onAccessibilityAction('delete'));
        await act(async () => s.bar('media-folder-actions').menu!.onAction('delete-folder'));
        expect(alerts).toHaveLength(2);
        status.reconnecting = true;
        await act(async () => alerts[0]!.buttons[1]!.onPress!());
        await act(async () => alerts[1]!.buttons[1]!.onPress!());
        expect(changes.deleteFile).not.toHaveBeenCalled();
        expect(changes.deleteFolder).not.toHaveBeenCalled();
        expect(s.all('UndoToast').map((node) => node.props.text)).toEqual(['Changing your files needs a connection.']);

        // The picker shows while the connection goes.
        status.reconnecting = false;
        picks.files = [{ uri: 'file:///tmp/a.jpg', name: 'a.jpg', mime: 'image/jpeg', bytes: 3, temporary: true }];
        pick.mockImplementationOnce(async () => {
            status.reconnecting = true;
            return { kind: 'picked' as const, files: picks.files };
        });
        await act(async () => s.bar('media-upload').menu!.onAction('files'));
        await settle();
        expect(changes.upload).not.toHaveBeenCalled();
        expect(announced).toEqual([]);
    });

    it('uploads what was picked into the open folder, and says the uploads started', async () => {
        picks.files = [{ uri: 'file:///tmp/a.jpg', name: 'a.jpg', mime: 'image/jpeg', bytes: 3, temporary: true }];
        const s = await render('reports/');
        await act(async () => s.bar('media-upload').menu!.onAction('photos'));
        await settle();
        expect(changes.upload).toHaveBeenCalledWith('reports/', picks.files, { fileMaxBytes: 100, photo: true });
        expect(announced).toEqual(['Uploading 1 file.']);
    });

    it('New folder asks a name by the web’s rule, makes it in the open folder and opens it', async () => {
        const s = await render('reports/');
        await act(async () => s.bar('media-new-folder').onPress());
        const prompt = () => s.all('TextPrompt')[0]!.props as { title: string; onSave: (text: string) => unknown };
        expect(prompt().title).toBe('New folder');
        let refused: unknown;
        await act(async () => {
            refused = await prompt().onSave('.x');
        });
        expect(refused).toEqual({ key: 'media.dialogs:invalid-name' });
        expect(changes.createFolder).not.toHaveBeenCalled();
        await act(async () => {
            refused = await prompt().onSave('q4');
        });
        expect(refused).toBeUndefined();
        expect(changes.createFolder).toHaveBeenCalledWith('reports/q4/');
        expect(navigation.dispatch).toHaveBeenCalledWith({
            type: 'PUSH',
            payload: { name: 'Media', params: { folder: 'reports/q4/' } },
        });
    });
});

describe('deleting', () => {
    it('a file asks in the web’s words, Cancel first, and only Delete sends', async () => {
        const s = await render('');
        expect(actions.fileMenu(file).accessibilityActions).toEqual([{ name: 'delete', label: 'Delete' }]);
        await act(async () => actions.fileMenu(file).onAccessibilityAction('delete'));
        expect(alerts).toHaveLength(1);
        expect(alerts[0]).toMatchObject({ title: 'Delete notes.txt?', message: 'It’s removed from your files.' });
        expect(alerts[0]!.buttons.map((button) => [button.text, button.style])).toEqual([
            ['Cancel', 'cancel'],
            ['Delete', 'destructive'],
        ]);
        expect(changes.deleteFile).not.toHaveBeenCalled();
        await act(async () => alerts[0]!.buttons[1]!.onPress!());
        await settle();
        expect(changes.deleteFile).toHaveBeenCalledWith(file);
        expect(s.all('UndoToast').map((node) => node.props.text)).toEqual(['Deleted notes.txt.']);
    });

    it('a refused delete says why', async () => {
        changes.deleteFile.mockResolvedValueOnce({
            outcome: 'refused',
            status: 401,
            code: null,
            params: {},
        } as never);
        const s = await render('');
        await act(async () => actions.fileMenu(file).onAccessibilityAction('delete'));
        await act(async () => alerts[0]!.buttons[1]!.onPress!());
        await settle();
        expect(s.all('UndoToast').map((node) => node.props.text)).toEqual(['Sign in again to change your files.']);
    });

    it('the open folder goes back to the one it was in once deleted, and says so', async () => {
        const s = await render('reports/');
        await act(async () => s.bar('media-folder-actions').menu!.onAction('delete-folder'));
        expect(alerts[0]!.title).toBe('Delete reports/ and everything in it?');
        await act(async () => alerts[0]!.buttons[1]!.onPress!());
        await settle();
        expect(changes.deleteFolder).toHaveBeenCalledWith('reports/');
        expect(navigation.dispatch).toHaveBeenCalledWith({
            type: 'POP',
            payload: { count: 1 },
            source: 'media-page',
            target: 'stack',
        });
        expect(announced).toEqual(['Deleted the folder and 2 files.']);
    });
});

describe('the uploads’ line', () => {
    it('says the file going with Cancel, and a failed one with Try again and Dismiss, each with its hint', async () => {
        const s = await render('');
        await act(async () =>
            setUploads({
                uploads: [
                    { id: 'm1', name: 'a.jpg', folder: '', bytes: 3, state: 'failed', failure: { kind: 'no-answer' } },
                    { id: 'm2', name: 'b.jpg', folder: '', bytes: 3, state: 'uploading', failure: null },
                ],
                done: 0,
                total: 1,
                notice: null,
            }),
        );
        const texts = s.all('Text').map((node) => node.props.children);
        expect(texts).toContain('Uploading b.jpg (1 of 1)…');
        expect(texts).toContain('Could not upload a.jpg.');
        expect(s.byId('media-upload-cancel').props).toMatchObject({
            label: 'Cancel',
            accessibilityHint: 'Stops the upload going and the ones waiting',
        });
        expect(s.byId('media-upload-retry').props.accessibilityHint).toBe('Uploads a.jpg again');
        expect(s.byId('media-upload-dismiss').props.accessibilityHint).toBe(
            'Removes a.jpg from this list without uploading it',
        );
        await act(async () => s.byId('media-upload-cancel').props.onPress());
        await act(async () => s.byId('media-upload-retry').props.onPress());
        await act(async () => s.byId('media-upload-dismiss').props.onPress());
        expect(changes.cancel).toHaveBeenCalled();
        expect(changes.retry).toHaveBeenCalledWith('m1');
        expect(changes.dismiss).toHaveBeenCalledWith('m1');
    });

    it('Try again offline sends nothing and says it needs a connection', async () => {
        const s = await render('');
        await act(async () =>
            setUploads({
                uploads: [
                    { id: 'm1', name: 'a.jpg', folder: '', bytes: 3, state: 'failed', failure: { kind: 'no-answer' } },
                ],
                done: 0,
                total: 0,
                notice: null,
            }),
        );
        status.reconnecting = true;
        await act(async () => s.byId('media-upload-retry').props.onPress());
        expect(changes.retry).not.toHaveBeenCalled();
        expect(s.all('UndoToast').map((node) => node.props.text)).toEqual(['Changing your files needs a connection.']);
    });

    it('says what the last run came to once, as a toast', async () => {
        const s = await render('');
        await act(async () => setUploads({ uploads: [], done: 0, total: 0, notice: { kind: 'uploaded', count: 2 } }));
        expect(s.all('UndoToast').map((node) => node.props.text)).toEqual(['Uploaded 2 files.']);
        await act(async () => s.all('UndoToast')[0]!.props.onHide());
        expect(changes.clearNotice).toHaveBeenCalled();
    });
});

// Late answers (socio-155), in the real React Navigation core's stack (tests/helpers/navigation-core.ts):
// the page that asked is gone, or another page opened over it, when the answer lands.
describe('an answer that lands after the person moved on', () => {
    type Route = { key: string; name: string; params?: { folder?: string } };
    type Container = {
        getRootState(): { routes: Route[]; index: number };
        dispatch(action: object): void;
    };
    type Built = {
        state: { routes: Route[] };
        descriptors: Record<string, { render(): ReactNode }>;
        NavigationContent: (props: { children: ReactNode }) => ReactNode;
    };

    async function mountStack() {
        const { navigationCore } = await import('../helpers/navigation-core');
        const { BaseNavigationContainer, createNavigatorFactory, useNavigationBuilder, StackRouter } = navigationCore;
        const build = useNavigationBuilder as unknown as (router: unknown, options: object) => Built;
        // As the native stack keeps them: every route mounted, the top last.
        const Stack = (props: { children: ReactNode; initialRouteName?: string }) => {
            const { state, descriptors, NavigationContent } = build(StackRouter, props);
            return h(
                NavigationContent,
                null,
                state.routes.map((route) => h('Page', { key: route.key }, descriptors[route.key]!.render())),
            );
        };
        const stack = createNavigatorFactory(Stack as never)() as unknown as {
            Navigator: (props: Record<string, unknown>) => ReactNode;
            Screen: (props: Record<string, unknown>) => ReactNode;
        };
        const MediaPage = ({ route }: { route: Route }) => h(Harness, { folder: route.params?.folder ?? '' });
        const Blank = () => null;
        const ref: { current: Container | null } = { current: null };
        realNavigation.on = true;
        let renderer!: ReactTestRenderer;
        await act(async () => {
            renderer = create(
                h(
                    BaseNavigationContainer as never,
                    { ref },
                    h(
                        stack.Navigator,
                        { initialRouteName: 'Root' },
                        h(stack.Screen, { name: 'Root', component: Blank }),
                        h(stack.Screen, { name: 'Media', component: MediaPage }),
                        h(stack.Screen, { name: 'Other', component: Blank }),
                    ),
                ),
            );
        });
        rendered.push(renderer);
        const go = (action: object) => act(async () => ref.current!.dispatch(action));
        await go({ type: 'PUSH', payload: { name: 'Media', params: { folder: 'reports/' } } });
        const shown = () =>
            ref.current!.getRootState().routes.map((route) => `${route.name}${route.params?.folder ?? ''}`);
        const all = (type: string) => renderer.root.findAll((node) => node.type === type);
        return { go, shown, all };
    }

    function held<T>() {
        let release: (value: T) => void = () => {};
        const promise = new Promise<T>((resolve) => {
            release = resolve;
        });
        return { promise, release };
    }

    async function startNewFolder(s: Awaited<ReturnType<typeof mountStack>>) {
        const answer = held<{ outcome: 'done'; value: { path: string } }>();
        changes.createFolder.mockImplementationOnce(() => answer.promise);
        const bar = actions.bar.find((item) => item.id === 'media-new-folder') as unknown as { onPress(): void };
        await act(async () => bar.onPress());
        const prompt = s.all('TextPrompt')[0]!.props as { onSave: (text: string) => Promise<unknown> };
        let saved!: Promise<unknown>;
        await act(async () => {
            saved = prompt.onSave('q4');
        });
        return async () => {
            await act(async () => {
                answer.release({ outcome: 'done', value: { path: 'reports/q4/' } });
                await saved;
            });
        };
    }

    it('New folder opens the new folder while the page that asked still shows', async () => {
        const s = await mountStack();
        const land = await startNewFolder(s);
        await land();
        expect(s.shown()).toEqual(['Root', 'Mediareports/', 'Mediareports/q4/']);
    });

    it('New folder opens nothing once the page that asked is gone', async () => {
        const s = await mountStack();
        const land = await startNewFolder(s);
        await s.go({ type: 'GO_BACK' });
        expect(s.shown()).toEqual(['Root']);
        await land();
        expect(s.shown()).toEqual(['Root']);
    });

    it('New folder opens nothing over a page opened meanwhile', async () => {
        const s = await mountStack();
        const land = await startNewFolder(s);
        await s.go({ type: 'PUSH', payload: { name: 'Other' } });
        await land();
        expect(s.shown()).toEqual(['Root', 'Mediareports/', 'Other']);
    });

    it('Delete folder closes the deleted folder’s page, never a page opened meanwhile', async () => {
        const s = await mountStack();
        const answer = held<{ outcome: 'done'; value: { deleted: number } }>();
        changes.deleteFolder.mockImplementationOnce(() => answer.promise);
        const menu = actions.bar.find((item) => item.id === 'media-folder-actions') as unknown as {
            menu: { onAction(name: string): void };
        };
        await act(async () => menu.menu.onAction('delete-folder'));
        await act(async () => alerts[0]!.buttons[1]!.onPress!());
        await s.go({ type: 'PUSH', payload: { name: 'Other' } });
        await act(async () => {
            answer.release({ outcome: 'done', value: { deleted: 2 } });
        });
        await settle();
        expect(s.shown()).toEqual(['Root', 'Other']);
        expect(announced).toEqual(['Deleted the folder and 2 files.']);
    });
});
