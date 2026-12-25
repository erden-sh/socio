import { BrokerError, BrokerUnreachableError } from '../net/factory/waiting';

// The rules for pictures attached to a reply into an interactive session (board S2's +; the broker's
// POST /api/session/upload, socio-plugins#285). No React Native here, so Node tests hold it.
//
// - A picture comes from the system photo picker (no library access is asked for) or the clipboard,
//   is rendered again as JPEG with its long edge at most LONG_EDGE_PX, and lower in quality until its
//   bytes fit the broker's per-picture cap. One that never fits is refused here, before any upload.
// - Pictures upload when the reply is sent, never when they are picked, so a picture removed from
//   the draft takes none of the session's quota. Each id is kept once it is uploaded, so a send that
//   failed sends the same ids again without uploading twice.
// - Any refusal keeps the draft: its words and its pictures.

/** The long edge a picture is scaled down to: the size models read a picture at without cutting it again. */
export const LONG_EDGE_PX = 1568;
/** The broker's largest picture, in bytes (uploads.ts UPLOAD_MAX_BYTES). */
export const UPLOAD_MAX_BYTES = 640 * 1024;
/** At most this many pictures in one message (uploads.ts ATTACHMENTS_MAX). */
export const ATTACHMENTS_MAX = 4;
/** The JPEG qualities tried in turn until the picture fits UPLOAD_MAX_BYTES. */
export const JPEG_QUALITIES = [0.85, 0.7, 0.55, 0.4] as const;

/** The broker's own refusal texts (uploads.ts TOO_LARGE_TEXT, QUOTA_TEXT). */
const BROKER_TOO_LARGE = 'image too large to send';
const BROKER_QUOTA = 'this session has too many attachments';

export const ATTACH_TOO_LARGE = "This picture is too large to send, even made smaller. Your reply hasn't been sent.";
export const ATTACH_QUOTA =
    "This session already holds as many pictures as it can take. They're removed when it ends. Your reply hasn't been sent.";
export const ATTACH_FAILED = "The picture didn't upload. Your reply hasn't been sent; try again.";
export const ATTACH_OFFLINE =
    "The factory can't be reached, so the picture didn't upload. Your reply hasn't been sent.";
export const PASTE_NOTHING = 'There is no picture to paste.';
export const PICK_FAILED = "That picture couldn't be read.";
export const ATTACH_FULL = `A reply takes up to ${ATTACHMENTS_MAX} pictures.`;

/** One picture ready to upload: JPEG bytes as base64, and a data URI for its thumbnail. */
export interface PreparedImage {
    readonly mediaType: 'image/jpeg';
    readonly data: string;
    readonly width: number;
    readonly height: number;
}

/** What preparing a picture gave. */
export type PrepareResult =
    | { readonly kind: 'ready'; readonly image: PreparedImage }
    | { readonly kind: 'cancelled' }
    | { readonly kind: 'none' }
    | { readonly kind: 'too-large' }
    | { readonly kind: 'failed' };

/** A picture in the draft: its upload id once it has one. */
export interface DraftImage {
    readonly key: string;
    readonly image: PreparedImage;
    readonly attachment: string | null;
}

/** The resize that brings the long edge to LONG_EDGE_PX, or null when it already fits. */
export function fitResize(
    width: number,
    height: number,
): { readonly width: number } | { readonly height: number } | null {
    if (Math.max(width, height) <= LONG_EDGE_PX) {
        return null;
    }
    return width >= height ? { width: LONG_EDGE_PX } : { height: LONG_EDGE_PX };
}

/** The bytes a base64 string holds. */
export function base64Bytes(data: string): number {
    const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    return (data.length / 4) * 3 - padding;
}

/** Whether a picture's base64 fits the broker's cap. */
export const fitsUpload = (data: string): boolean => data !== '' && base64Bytes(data) <= UPLOAD_MAX_BYTES;

/** A thumbnail's source for a prepared picture. */
export const thumbnailUri = (image: PreparedImage): string => `data:${image.mediaType};base64,${image.data}`;

/** What a failed upload says: too large, the session's quota, offline, or that it failed. */
export function uploadFailureText(error: unknown): string {
    if (error instanceof BrokerUnreachableError) {
        return ATTACH_OFFLINE;
    }
    if (error instanceof BrokerError && error.status === 413) {
        if (error.message.startsWith(BROKER_QUOTA)) {
            return ATTACH_QUOTA;
        }
        if (error.message.startsWith(BROKER_TOO_LARGE)) {
            return ATTACH_TOO_LARGE;
        }
    }
    return ATTACH_FAILED;
}

/** What a picture that couldn't be added says; null when nothing needs saying (canceled). */
export function prepareFailureText(result: Exclude<PrepareResult, { kind: 'ready' }>): string | null {
    switch (result.kind) {
        case 'cancelled':
            return null;
        case 'none':
            return PASTE_NOTHING;
        case 'too-large':
            return ATTACH_TOO_LARGE.replace(" Your reply hasn't been sent.", '');
        case 'failed':
            return PICK_FAILED;
    }
}

/**
 * Uploads each draft picture that has no id yet, in order, and keeps each id as it comes
 * (`onUploaded`), so a later try uploads only what is left. Resolves to every id, or throws the
 * first upload's failure.
 */
export async function uploadDraft(
    images: readonly DraftImage[],
    upload: (image: PreparedImage) => Promise<string>,
    onUploaded: (key: string, attachment: string) => void,
): Promise<string[]> {
    const ids: string[] = [];
    for (const item of images) {
        if (item.attachment !== null) {
            ids.push(item.attachment);
            continue;
        }
        const attachment = await upload(item.image);
        onUploaded(item.key, attachment);
        ids.push(attachment);
    }
    return ids;
}
