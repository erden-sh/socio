import { useEffect, useSyncExternalStore } from 'react';
import { Alert, Linking } from 'react-native';

import { CAMERA_DENIED, OPEN_SETTINGS, PICK_FAILED } from '../chat/attachment-tray';
import { ACTIONS } from '../chat/long-press';
import {
    addPastedImage,
    addPickedImage,
    PASTE_ADDING,
    PASTE_FAILED,
    PASTE_NEEDS_CONNECTION,
    PASTE_NOTHING,
    type PastedImage,
    type PasteImageResult,
    PHOTO_NEEDS_CONNECTION,
} from '../editor/paste-image';
import type { EditorSession } from '../editor/session';
import { useSay } from '../i18n/use-t';
import { useSyncStatus, useWorkspaceScope } from '../live';
import type { AuthedFetch } from '../net/authed-fetch';
import { appState } from '../platform/app-state';
import {
    clipboardHasImage,
    measureImage,
    onClipboardChange,
    readClipboardImage,
    writePastedImage,
} from '../platform/pasted-image';
import { clearPickerCache, pick } from '../platform/pickers';
import type { FileUploads } from '../sync/upload-file';

// Pasting a picture into a page's editor (CB-358): the WebView's own
// paste (the session's `onPasteImage`) and the toolbar's Paste image both end
// in `addPastedImage` (the upload to Files, then the Space's image) and the
// block at the cursor. One paste at a time, online only; the banner says
// "Adding the image…", then why not, or "Saved to your Files" the first time.
// Paste image is on while the clipboard holds an image: asked as the editor
// shows, on each return to the app and on each clipboard change, never on a
// timer; the clipboard itself is read only on the tap. The toolbar's Add photo
// (socio-140) is a menu of Camera and Photos: the picker's photo takes the
// same upload and Space image (`addPickedImage`), one at a time with the
// pastes, online only, and comes to the WebView from the image cache.

/** What a paste needs of the open editor, the page and the scope. */
interface PasteTarget {
    readonly session: EditorSession;
    readonly spaceId: string;
    readonly online: boolean;
    readonly uploads: FileUploads;
    readonly fetch: AuthedFetch;
    /** The camera refused: the system's alert with Open Settings, as the chat's and Media's. */
    readonly cameraDenied: () => void;
}

export interface PagePaste {
    /** For the session's `onPasteImage`: a picture the WebView's paste handed over. */
    readonly fromWebView: (image: PastedImage) => void;
    /** Paste image's tap. */
    readonly fromClipboard: () => void;
    /** Add photo's menu (socio-140): a photo from the camera or the library. */
    readonly fromPicker: (source: 'camera' | 'photos') => void;
    /** The editor and page it pastes into, as they change; null as the editor goes. */
    connect(target: PasteTarget | null): void;
    /** What the clipboard holds, from `hasImageAsync`. */
    setClipboardImage(has: boolean): void;
    /** Paste image is on: the clipboard holds an image and no paste is going. */
    canPaste(): boolean;
    /** Add photo is on: no paste or photo is going. */
    canAddPhoto(): boolean;
    subscribe(listener: () => void): () => void;
}

/** One editor's paste, made once with the screen (before its session, which takes `fromWebView`). */
export function createPagePaste(): PagePaste {
    let target: PasteTarget | null = null;
    let going = false;
    let hasImage = false;
    const listeners = new Set<() => void>();
    const emit = () => listeners.forEach((listener) => listener());

    /** The block `add` gives, at the cursor; one paste or photo at a time, online only. */
    const insert = async (
        offline: typeof PASTE_NEEDS_CONNECTION,
        add: (at: PasteTarget) => Promise<{ result: PasteImageResult; dataUri?: string } | null>,
    ) => {
        const at = target;
        if (at === null || going) {
            return;
        }
        const { session } = at;
        if (!at.online) {
            session.showNotice(offline);
            return;
        }
        going = true;
        emit();
        try {
            const added = await add(at);
            if (added === null) {
                return;
            }
            const { result, dataUri } = added;
            if (result.kind === 'refused') {
                session.showNotice(result.text);
            } else if (!session.insertImage(result.image, dataUri)) {
                session.showNotice(PASTE_FAILED);
            } else {
                const note = at.uploads.takeSavedNote();
                if (note === null) {
                    session.dismissNotice();
                } else {
                    session.showNotice(note);
                }
            }
        } catch (error) {
            console.warn('[editor] the image was not added', error);
            session.showNotice(PASTE_FAILED);
        } finally {
            going = false;
            emit();
            // expo-image-manipulator's renderings (the profile's, the measure's).
            clearPickerCache();
        }
    };

    const options = (at: PasteTarget) => ({
        spaceId: at.spaceId,
        connected: () => target?.online ?? false,
        uploads: at.uploads,
        fetch: at.fetch,
        measure: measureImage,
        onError: (error: unknown) => console.warn('[editor] the image', error),
    });

    const paste = (take: () => Promise<PastedImage | null>) =>
        insert(PASTE_NEEDS_CONNECTION, async (at) => {
            const pasted = await take();
            if (pasted === null) {
                at.session.showNotice(PASTE_NOTHING);
                return null;
            }
            at.session.showNotice(PASTE_ADDING);
            const result = await addPastedImage({ ...options(at), writeTemporary: writePastedImage }, pasted);
            return { result, dataUri: pasted.dataUri };
        });

    const photo = (source: 'camera' | 'photos') =>
        insert(PHOTO_NEEDS_CONNECTION, async (at) => {
            const picked = await pick(source, 1).catch((error: unknown) => {
                console.warn('[editor] the picker failed', error);
                return null;
            });
            if (picked === null) {
                at.session.showNotice(PICK_FAILED);
                return null;
            }
            if (picked.kind === 'denied') {
                at.cameraDenied();
                return null;
            }
            const file = picked.kind === 'picked' ? picked.files[0] : undefined;
            if (file === undefined) {
                return null;
            }
            at.session.showNotice(PASTE_ADDING);
            // The picture comes to the WebView from the image cache, as the page's own do.
            return { result: await addPickedImage(options(at), file) };
        });

    return {
        fromWebView: (image) => void paste(async () => image),
        fromClipboard: () => void paste(readClipboardImage),
        fromPicker: (source) => void photo(source),
        connect(next) {
            target = next;
        },
        setClipboardImage(has) {
            if (has !== hasImage) {
                hasImage = has;
                emit();
            }
        },
        canPaste: () => hasImage && !going,
        canAddPhoto: () => !going,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
}

/** Binds a page's paste to the open editor and the clipboard; whether Paste image is on. */
export function usePagePaste(paste: PagePaste, spaceId: string | null, session: EditorSession): boolean {
    const scope = useWorkspaceScope();
    const { reconnecting } = useSyncStatus();
    const { uploads, fetch } = scope;
    const say = useSay();

    useEffect(() => {
        const cameraDenied = () =>
            Alert.alert(say(CAMERA_DENIED), undefined, [
                { text: say(ACTIONS.cancel), style: 'cancel' },
                { text: say(OPEN_SETTINGS), onPress: () => void Linking.openSettings() },
            ]);
        paste.connect(
            spaceId === null ? null : { session, spaceId, online: !reconnecting, uploads, fetch, cameraDenied },
        );
        return () => paste.connect(null);
    }, [paste, session, spaceId, reconnecting, uploads, fetch, say]);

    useEffect(() => {
        if (spaceId === null) {
            return;
        }
        let live = true;
        const check = () => {
            clipboardHasImage()
                .then((has) => {
                    if (live) {
                        paste.setClipboardImage(has);
                    }
                })
                .catch((error: unknown) => console.warn('[editor] the clipboard was not checked', error));
        };
        check();
        const stopClipboard = onClipboardChange(check);
        const stopAppState = appState.subscribe((next) => {
            if (next === 'active') {
                check();
            }
        });
        return () => {
            live = false;
            stopClipboard();
            stopAppState();
        };
    }, [paste, spaceId]);

    return useSyncExternalStore(paste.subscribe, paste.canPaste);
}
