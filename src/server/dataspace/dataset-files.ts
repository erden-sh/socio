/**
 * Files for file fields (CB-451, build step 10): what an upload into a
 * dataset's attachment namespace may be, where it is stored, and how its
 * bytes are served.
 *
 * - **Checked by content**: the bytes' own signature decides the type
 *   (`DATASET_FILE_TYPES`: PNG, JPEG, GIF, WebP and PDF), never the name
 *   or a declared type, so SVG, HTML and anything else is refused.
 * - **Stored** with `DataSpace.putFile` under the dataset owner's
 *   `datasets/<datasetId>/files/<uuid>.<ext>`: a path the server makes
 *   alone, so no name a person sends reaches it. The name they gave is
 *   kept apart, for display.
 * - **Served** with `nosniff`, `Content-Security-Policy: default-src
 *   'none'; sandbox`, images inline and everything else as an attachment,
 *   the type sniffed again from the bytes.
 */
import { randomUUID } from 'node:crypto';

import { DATASET_FILE_TYPES, DATASET_UPLOADS_PER_MINUTE } from '@socio/shared/dataset-views/contract';
import { cleanName, sniffType } from '@socio/shared/media/file-types';

export type DatasetFileType = (typeof DATASET_FILE_TYPES)[number];

const EXTENSIONS: Record<DatasetFileType, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'application/pdf': 'pdf',
};

const INLINE: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** The type a dataset takes these bytes as, by their signature alone; undefined: not one it takes. */
export function datasetFileType(bytes: Uint8Array): DatasetFileType | undefined {
    const sniffed = sniffType(bytes);
    return sniffed && (DATASET_FILE_TYPES as readonly string[]).includes(sniffed)
        ? (sniffed as DatasetFileType)
        : undefined;
}

/** The folder of a dataset's attachments in its owner's files. */
export const datasetFilesFolder = (datasetId: string) => `datasets/${datasetId}/files/`;

/** A new attachment's path: made by the server, never from the name a person sent. */
export const datasetFilePath = (datasetId: string, type: DatasetFileType) =>
    `${datasetFilesFolder(datasetId)}${randomUUID()}.${EXTENSIONS[type]}`;

/** The name a person gave the file (`X-File-Name`, URI-encoded), as it is shown; a fallback by type. */
export function datasetFileName(header: string | undefined, type: DatasetFileType): string {
    let name = '';
    try {
        name = decodeURIComponent(header ?? '');
    } catch {
        // Not readable: the fallback.
    }
    return cleanName(name, `file.${EXTENSIONS[type]}`).slice(0, 200);
}

/** How stored bytes are served: their sniffed type, and inline only for images (unless a download is asked for). */
export function servedDatasetFile(bytes: Uint8Array, download: boolean) {
    const type = datasetFileType(bytes);
    return {
        contentType: type ?? 'application/octet-stream',
        inline: !download && !!type && INLINE.has(type),
    };
}

/** `Content-Disposition` with the name as given, safely encoded: no quote, backslash or control character. */
export function contentDisposition(inline: boolean, name: string) {
    const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
    return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** Uploads a minute per person (`DATASET_UPLOADS_PER_MINUTE`), across datasets. */
export class UploadRate {
    private recent = new Map<string, number[]>();
    constructor(private readonly max = DATASET_UPLOADS_PER_MINUTE) {}
    /** Counts one for the person when there is room; false when the minute is full. */
    take(userId: string, now = Date.now()): boolean {
        const within = (this.recent.get(userId) ?? []).filter((at) => at > now - 60_000);
        if (within.length >= this.max) {
            this.recent.set(userId, within);
            return false;
        }
        within.push(now);
        this.recent.set(userId, within);
        return true;
    }
}
