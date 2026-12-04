/**
 * Files for file fields (CB-451, step 10), the parts without React: the upload into a
 * dataset's attachment namespace (`POST /api/data/datasets/:id/files`) with its progress, and
 * how a file is shown and opened.
 *
 * A file's type is the one the server found in its content (`ViewFile.type`), never its name's.
 * Nothing is ever rendered as HTML: an image is an `<img>` of the download route, any other file
 * a link to it (which the server sends as an attachment).
 */
import {
    DATASET_FILE_TYPES,
    DATASET_UPLOAD_HEADER,
    DATASET_UPLOAD_NAME_HEADER,
    DATASET_UPLOAD_TYPE_HEADER,
    datasetFileUploaded,
    viewRoutes,
    type DatasetFileUploaded,
    type ViewFile,
} from '@socio/shared/dataset-views/contract';
import { DATASET_VIEWS_SCHEMA } from '@socio/shared/dataset-views/schema';

import { postWrite } from '../../../lib/change-channel';

import type { Refused } from './row-writes';

/** What the file input offers to choose: the types datasets take (the server checks the content anyway). */
export const FILE_ACCEPT = DATASET_FILE_TYPES.join(',');

/** Image types an `<img>` shows: the ones datasets take, never SVG. */
const IMAGES = new Set<string>(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** Whether a file (by the type its content has) shows as an image. */
export const isImage = (file: Pick<ViewFile, 'type'>) => IMAGES.has(file.type);

/** A file's short type for its chip: `PNG`, `PDF`; another type by its subtype. */
export function typeLabel(type: string): string {
    const sub = type.split('/')[1] ?? type;
    return (sub === 'jpeg' ? 'jpg' : sub).replace(/^x-/, '').toUpperCase();
}

/** Where a file opens: an image inline, anything else as a download. */
export function fileHref(datasetId: string, id: string, file: Pick<ViewFile, 'type'>): string {
    return viewRoutes(datasetId, '_').file(id, isImage(file) ? {} : { download: true });
}

/** An image's small picture: its thumbnail when the server made one, else the image itself. */
export function thumbSrc(datasetId: string, id: string, file: ViewFile): string | undefined {
    if (!isImage(file)) {
        return undefined;
    }
    return viewRoutes(datasetId, '_').file(id, file.thumb ? { thumb: true } : {});
}

export type UploadOutcome = { kind: 'uploaded'; file: DatasetFileUploaded['file'] } | { kind: 'aborted' } | Refused;

/**
 * One file's bytes to the dataset, with `onProgress` (0 to 1) as they go. XHR rather than
 * fetch, for upload progress. Nothing is set in a row: the caller writes the id.
 */
export function uploadDatasetFile(
    datasetId: string,
    file: File,
    options: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
): Promise<UploadOutcome> {
    const path = `${viewRoutes(datasetId, '_').files}?schema=${DATASET_VIEWS_SCHEMA}`;
    return new Promise((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', path);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');
        xhr.setRequestHeader(DATASET_UPLOAD_HEADER, '1');
        xhr.setRequestHeader(DATASET_UPLOAD_NAME_HEADER, encodeURIComponent(file.name));
        // Advisory: the server decides by content.
        if (file.type) {
            xhr.setRequestHeader(DATASET_UPLOAD_TYPE_HEADER, file.type);
        }
        xhr.upload.onprogress = (event) => {
            if (event.lengthComputable && event.total > 0) {
                options.onProgress?.(event.loaded / event.total);
            }
        };
        xhr.onload = () => {
            let body: unknown;
            try {
                body = JSON.parse(xhr.responseText) as unknown;
            } catch {
                // Read by its status below.
            }
            if (xhr.status === 201) {
                const parsed = datasetFileUploaded.safeParse(body);
                if (parsed.success) {
                    postWrite(viewRoutes(datasetId, '_').files.replace(/^\/api/, ''));
                    resolve({ kind: 'uploaded', file: parsed.data.file });
                    return;
                }
            }
            resolve({ kind: 'refused', status: xhr.status, body });
        };
        xhr.onerror = () => resolve({ kind: 'offline' });
        xhr.ontimeout = () => resolve({ kind: 'offline' });
        xhr.onabort = () => resolve({ kind: 'aborted' });
        if (options.signal?.aborted) {
            resolve({ kind: 'aborted' });
            return;
        }
        options.signal?.addEventListener('abort', () => xhr.abort(), { once: true });
        xhr.send(file);
    });
}
