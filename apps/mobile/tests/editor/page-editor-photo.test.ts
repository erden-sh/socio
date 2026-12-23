import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { EditorSession } from '../../src/editor/session';
import type { FileUploads } from '../../src/sync/upload-file';

// The page editor's Add photo (src/screens/page-editor-paste.ts, socio-140):
// a refused camera asks in the system's alert with Open Settings, as the
// chat's and Media's do, never only a notice; offline nothing is picked.

vi.mock('react-native', () => ({ Alert: { alert: vi.fn() }, Linking: { openSettings: vi.fn() } }));
vi.mock('../../src/live', () => ({ useSyncStatus: () => ({}), useWorkspaceScope: () => ({}) }));
vi.mock('../../src/i18n/use-t', () => ({ useSay: () => String }));
vi.mock('../../src/platform/app-state', () => ({ appState: { subscribe: () => () => {} } }));
vi.mock('../../src/platform/pasted-image', () => ({
    clipboardHasImage: vi.fn(),
    measureImage: vi.fn(),
    onClipboardChange: vi.fn(),
    readClipboardImage: vi.fn(),
    writePastedImage: vi.fn(),
}));
const pick = vi.fn(async () => ({ kind: 'denied' as const }));
vi.mock('../../src/platform/pickers', () => ({ pick: () => pick(), clearPickerCache: vi.fn() }));

const { createPagePaste } = await import('../../src/screens/page-editor-paste');
const { PHOTO_NEEDS_CONNECTION } = await import('../../src/editor/paste-image');

const session = () => ({ showNotice: vi.fn(), dismissNotice: vi.fn(), insertImage: vi.fn() });

beforeEach(() => vi.clearAllMocks());

describe('Add photo', () => {
    it('hands a refused camera to the alert with Open Settings, and is on again after', async () => {
        const paste = createPagePaste();
        const editor = session();
        const cameraDenied = vi.fn();
        paste.connect({
            session: editor as unknown as EditorSession,
            spaceId: 's1',
            online: true,
            uploads: {} as FileUploads,
            fetch: vi.fn(),
            cameraDenied,
        });
        paste.fromPicker('camera');
        await vi.waitFor(() => expect(cameraDenied).toHaveBeenCalledTimes(1));
        expect(editor.showNotice).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(paste.canAddPhoto()).toBe(true));
    });

    it('offline, says it needs a connection and opens no picker', () => {
        const paste = createPagePaste();
        const editor = session();
        paste.connect({
            session: editor as unknown as EditorSession,
            spaceId: 's1',
            online: false,
            uploads: {} as FileUploads,
            fetch: vi.fn(),
            cameraDenied: vi.fn(),
        });
        paste.fromPicker('photos');
        expect(editor.showNotice).toHaveBeenCalledWith(PHOTO_NEEDS_CONNECTION);
        expect(pick).not.toHaveBeenCalled();
    });

    it('builds the alert as the chat’s and Media’s: Cancel, then Open Settings', () => {
        const source = readFileSync(join(import.meta.dirname, '../../src/screens/page-editor-paste.ts'), 'utf8');
        expect(source).toContain(`Alert.alert(say(CAMERA_DENIED), undefined, [
                { text: say(ACTIONS.cancel), style: 'cancel' },
                { text: say(OPEN_SETTINGS), onPress: () => void Linking.openSettings() },`);
    });
});
