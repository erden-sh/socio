import type { MediaItem } from '@socio/shared/media-types';
import { MEDIA_LIMITS } from '@socio/shared/media-types';

import { PICK_LINES, type PickSource } from '../chat/attachment-tray';
import type { LineAction } from '../chat/long-press';
import type { Words } from '../i18n/words';
import type {
    MediaChangeResult,
    MediaRefusal,
    MediaUpload,
    MediaUploadAdd,
    MediaUploadsNotice,
    MediaUploadsState,
} from '../sync/media-changes';

// Media's changes on a phone (socio-140; the web's MediaPage, ItemMenu and
// MediaDialogs): the bar's Upload and New folder, a folder's Delete folder, a
// file's Delete, their questions and what came of each, and the uploads'
// line, in words. No React Native: tests/shell runs it under Node.
// - The web's words where the sense is the same (`media`, `media.dialogs`,
//   `errors.media`, `errors.dataspace`), the phone's own in `app.media`.
// - A refusal is worded by its code, then its status, never the server's text.
// - Everyone signed in may change their own files (the server's media routes
//   have no role rule; a data token or service key never reaches the app), so
//   every action shows to everyone, as on the web; what the server refuses
//   (a session that ended, the space full, a file too large) is said.

const appMedia = (key: string, values?: Words['values']): Words =>
    values === undefined ? { key: `app.media:${key}` } : { key: `app.media:${key}`, values };
const webMedia = (key: string, values?: Words['values']): Words =>
    values === undefined ? { key: `media:${key}` } : { key: `media:${key}`, values };
const dialogs = (key: string, values?: Words['values']): Words =>
    values === undefined ? { key: `media.dialogs:${key}` } : { key: `media.dialogs:${key}`, values };
const mediaError = (code: string, values?: Words['values']): Words =>
    values === undefined ? { key: `errors.media:${code}` } : { key: `errors.media:${code}`, values };

const MB = 1048576;

export const UPLOAD_LABEL = webMedia('upload-label');
export const NEW_FOLDER = webMedia('new-folder');
export const FOLDER_ACTIONS = webMedia('folder-actions');
export const DELETE_FOLDER = webMedia('delete-folder');
export const DELETE = dialogs('delete');
export const CANCEL = dialogs('cancel');
export const FOLDER_NAME = dialogs('name');
export const NEEDS_CONNECTION = appMedia('needs-connection');
export const NO_ANSWER = appMedia('no-answer');
export const UPLOAD_CANCEL = appMedia('upload.cancel');
export const UPLOAD_CANCEL_LABEL = appMedia('upload.cancel-label');
export const UPLOAD_TRY_AGAIN = appMedia('upload.try-again');
export const UPLOAD_DISMISS = appMedia('upload.dismiss');

/** The Upload menu's choices, in the composer's order and words. */
export const UPLOAD_SOURCES: readonly PickSource[] = ['photos', 'camera', 'files'];
export const uploadMenu = (): LineAction[] =>
    UPLOAD_SOURCES.map((source) => ({ name: source, label: PICK_LINES[source] }));

/** At most this many files from one pick (the server takes MEDIA_LIMITS.uploadsPerMinute a minute). */
export const MEDIA_PICK_MAX = 30;

/** The data space's path segment rule, as the web's MoveDialog checks a name (`FILE_SEGMENT`). */
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,127}$/;

/** Why New folder can't take `name`, or undefined: the web's `invalid-name`. */
export function folderNameProblem(name: string): Words | undefined {
    const trimmed = name.trim();
    return SEGMENT.test(trimmed) && !/^\.+$/.test(trimmed) ? undefined : dialogs('invalid-name');
}

/** The new folder's path in `parent`: `reports/` + `q3` → `reports/q3/`. */
export const newFolderPath = (parent: string, name: string) => `${parent}${name.trim()}/`;

/** A file's long-press menu (the web's ItemMenu, without Move for now). */
export const fileMenu = (): LineAction[] => [{ name: 'delete', label: webMedia('item.delete'), destructive: true }];

/** The open folder's ⋯ (the web's Folder actions, without Socio access and Rename for now). */
export const folderMenu = (): LineAction[] => [{ name: 'delete-folder', label: DELETE_FOLDER, destructive: true }];

/** A system alert's question: its title, message and destructive button. */
export interface MediaQuestion {
    readonly title: Words;
    readonly message: Words;
    readonly action: Words;
}

/** The web's delete-file confirm, naming the conversations it was attached in. */
export function deleteFileQuestion(item: Pick<MediaItem, 'name' | 'attachments'>): MediaQuestion {
    const attached = item.attachments.length;
    return {
        title: dialogs('delete-file.title', { name: item.name }),
        message: attached > 0 ? dialogs('delete-file.attached', { count: attached }) : dialogs('delete-file.body'),
        action: DELETE,
    };
}

/** The web's delete-folder confirm, which names the folder by its path. */
export const deleteFolderQuestion = (folder: string): MediaQuestion => ({
    title: dialogs('delete-folder.title', { folder }),
    message: dialogs('delete-folder.body'),
    action: DELETE,
});

/** The codes this build words, each with what its words name. */
function codeWords(refusal: MediaRefusal): Words | null {
    const { code, params } = refusal;
    const number = (name: string, fallback: number) =>
        typeof params[name] === 'number' ? (params[name] as number) : fallback;
    const text = (name: string) => (typeof params[name] === 'string' ? (params[name] as string) : '');
    switch (code) {
        case 'media.file_too_large':
            return mediaError('file_too_large', { max: number('max', 0) });
        case 'media.upload_rate':
            return mediaError('upload_rate', { max: number('max', MEDIA_LIMITS.uploadsPerMinute) });
        case 'media.file_empty':
        case 'media.no_free_name':
        case 'media.file_not_found':
        case 'media.folder_name_missing':
        case 'media.sign_in_required':
            return mediaError(code.slice('media.'.length));
        case 'media.folder_exists':
        case 'media.folder_not_found':
        case 'media.folder_not_empty':
            return mediaError(code.slice('media.'.length), { path: text('path') });
        case 'dataspace.space_full_files':
            return { key: 'errors.dataspace:space_full_files' };
        case 'dataspace.user_space_full':
            return { key: 'errors.dataspace:user_space_full', values: { max: number('max', 0) } };
        default:
            return null;
    }
}

/** A refusal's words: by its code, else its status, else `fallback` (the web's "Could not …"). */
export function refusalWords(refusal: MediaRefusal, fallback: Words, fileMaxBytes?: number | null): Words {
    const coded = codeWords(refusal);
    if (coded !== null) {
        return coded;
    }
    switch (refusal.status) {
        case 401:
            return appMedia('sign-in');
        case 413:
            return fileMaxBytes === null || fileMaxBytes === undefined
                ? { key: 'errors.dataspace:file_too_large' }
                : mediaError('file_too_large', { max: Math.round(fileMaxBytes / MB) });
        case 429:
            return mediaError('upload_rate', { max: MEDIA_LIMITS.uploadsPerMinute });
        default:
            return fallback;
    }
}

/** What a new folder, a delete or a folder delete came to: the web's toast, or why not. */
export type MediaChangeKind = 'new-folder' | 'delete-file' | 'delete-folder';

export interface MediaChangeNotice {
    readonly text: Words;
    readonly failed: boolean;
}

export function changeNotice(
    kind: MediaChangeKind,
    result: MediaChangeResult<unknown>,
    name = '',
): MediaChangeNotice | null {
    if (result.outcome === 'no-answer') {
        return { text: NO_ANSWER, failed: true };
    }
    if (result.outcome === 'refused') {
        const fallback =
            kind === 'new-folder'
                ? dialogs('create-failed')
                : kind === 'delete-file'
                  ? dialogs('delete-file.failed')
                  : dialogs('delete-folder.failed');
        return { text: refusalWords(result, fallback), failed: true };
    }
    switch (kind) {
        case 'new-folder':
            // The web opens the new folder and says nothing.
            return null;
        case 'delete-file':
            return { text: dialogs('delete-file.deleted', { name }), failed: false };
        case 'delete-folder': {
            const value = result.value as { deleted?: number } | null;
            return { text: dialogs('delete-folder.deleted', { count: value?.deleted ?? 0 }), failed: false };
        }
    }
}

/** What a pick couldn't queue: the web's `too-big` line, and the files the phone couldn't read. */
export function addProblems(added: MediaUploadAdd, fileMaxBytes: number | null): readonly Words[] {
    const problems: Words[] = [];
    if (added.tooBig.length > 0) {
        problems.push(webMedia('too-big', { names: [...added.tooBig], max: fileMaxBytes ?? 0 }));
    }
    if (added.notCopied.length > 0) {
        problems.push(appMedia('upload.not-copied', { names: [...added.notCopied] }));
    }
    return problems;
}

/** What a screen reader hears as uploads start. */
export const uploadsStarted = (count: number): Words => appMedia('upload.started', { count });

/** The line while uploads go: which file of how many (expo/fetch gives no percent). */
export function uploadLine(state: MediaUploadsState): Words | null {
    const going = state.uploads.find((upload) => upload.state === 'uploading');
    if (going === undefined) {
        return null;
    }
    return appMedia('upload.progress', {
        name: going.name,
        at: Math.min(state.done + 1, Math.max(state.total, 1)),
        total: Math.max(state.total, 1),
    });
}

/** A failed upload's row: the web's "Could not upload …", then why. */
export interface FailedUploadRow {
    readonly id: string;
    readonly title: Words;
    readonly reason: Words;
    /** Try again: not for a copy the phone lost. */
    readonly retry: Words | null;
    readonly dismiss: Words;
}

export function failedUploads(state: MediaUploadsState, fileMaxBytes?: number | null): FailedUploadRow[] {
    return state.uploads
        .filter(
            (upload): upload is MediaUpload & { failure: NonNullable<MediaUpload['failure']> } =>
                upload.state === 'failed' && upload.failure !== null,
        )
        .map((upload) => {
            const { failure, name } = upload;
            const reason =
                failure.kind === 'no-answer'
                    ? appMedia('upload.no-answer', { name })
                    : failure.kind === 'missing'
                      ? appMedia('upload.missing', { name })
                      : refusalWords(failure, webMedia('upload-failed', { name }), fileMaxBytes);
            return {
                id: upload.id,
                title: webMedia('upload-failed', { name }),
                reason,
                retry: failure.kind === 'missing' ? null : appMedia('upload.try-again-label', { name }),
                dismiss: appMedia('upload.dismiss-label', { name }),
            };
        });
}

/** What the last run came to: the web's "Uploaded 3 files.", or that it was canceled. */
export function uploadsNotice(notice: MediaUploadsNotice): Words {
    if (notice.kind === 'uploaded') {
        return webMedia('uploaded', { count: notice.count });
    }
    return notice.count > 0 ? appMedia('upload.canceled-after', { count: notice.count }) : appMedia('upload.canceled');
}
