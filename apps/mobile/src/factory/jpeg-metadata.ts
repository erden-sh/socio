// A reply's pictures go from the broker into a Claude session, an outside service, so a photo's
// location must never travel with it. expo-image-manipulator re-encodes each picture, but whether a
// platform carries metadata over is not ours to rely on: every JPEG is stripped here, after the
// re-encode and before its upload. No React Native, so Node tests hold it.
//
// What stays: the image itself (frame, tables, scans), APP0 (JFIF), the ICC color profile (APP2
// `ICC_PROFILE`) and APP14 `Adobe` (how the colors are encoded). What goes: every other APPn segment
// (APP1's EXIF with its GPS block, and XMP, among them) and comments.

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const DECODE = new Map([...BASE64].map((char, index) => [char, index]));

/** Base64 to bytes; null for text that isn't base64. */
export function fromBase64(data: string): Uint8Array | null {
    if (data.length % 4 !== 0) {
        return null;
    }
    const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    const bytes = new Uint8Array((data.length / 4) * 3 - padding);
    let at = 0;
    for (let index = 0; index < data.length; index += 4) {
        const quad = [0, 1, 2, 3].map((offset) => {
            const char = data[index + offset]!;
            return char === '=' && index + offset >= data.length - padding ? 0 : DECODE.get(char);
        });
        if (quad.some((value) => value === undefined)) {
            return null;
        }
        const [a, b, c, d] = quad as [number, number, number, number];
        const triple = (a << 18) | (b << 12) | (c << 6) | d;
        for (const shift of [16, 8, 0]) {
            if (at < bytes.length) {
                bytes[at++] = (triple >> shift) & 0xff;
            }
        }
    }
    return bytes;
}

/** Bytes to base64. */
export function toBase64(bytes: Uint8Array): string {
    let out = '';
    for (let index = 0; index < bytes.length; index += 3) {
        const a = bytes[index]!;
        const b = index + 1 < bytes.length ? bytes[index + 1]! : 0;
        const c = index + 2 < bytes.length ? bytes[index + 2]! : 0;
        const triple = (a << 16) | (b << 8) | c;
        out += BASE64[(triple >> 18) & 63]! + BASE64[(triple >> 12) & 63]!;
        out += index + 1 < bytes.length ? BASE64[(triple >> 6) & 63]! : '=';
        out += index + 2 < bytes.length ? BASE64[triple & 63]! : '=';
    }
    return out;
}

const startsWith = (bytes: Uint8Array, at: number, text: string) =>
    [...text].every((char, index) => bytes[at + index] === char.charCodeAt(0));

/** One segment before the image data: its marker and where its payload sits. */
interface Segment {
    readonly marker: number;
    readonly start: number;
    readonly end: number;
}

/** A JPEG's segments up to its first scan, and where the scan starts; null for bytes that aren't a JPEG. */
export function jpegSegments(bytes: Uint8Array): { segments: Segment[]; scan: number } | null {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
        return null;
    }
    const segments: Segment[] = [];
    let at = 2;
    while (at + 4 <= bytes.length) {
        if (bytes[at] !== 0xff) {
            return null;
        }
        const marker = bytes[at + 1]!;
        if (marker === 0xff) {
            at += 1; // fill byte
            continue;
        }
        if (marker === 0xda) {
            return { segments, scan: at };
        }
        if (marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
            return null; // the image ends (or a restart) before any scan: not a picture to send
        }
        const length = (bytes[at + 2]! << 8) | bytes[at + 3]!;
        if (length < 2 || at + 2 + length > bytes.length) {
            return null;
        }
        segments.push({ marker, start: at, end: at + 2 + length });
        at += 2 + length;
    }
    return null;
}

/** Whether a segment stays: the image's own, JFIF, the ICC profile and Adobe's color transform. */
function keeps(bytes: Uint8Array, segment: Segment): boolean {
    const { marker, start } = segment;
    if (marker === 0xfe) {
        return false; // a comment
    }
    if (marker < 0xe0 || marker > 0xef) {
        return true; // tables, frame, restart interval: the image itself
    }
    const payload = start + 4;
    return (
        marker === 0xe0 ||
        (marker === 0xe2 && startsWith(bytes, payload, 'ICC_PROFILE\0')) ||
        (marker === 0xee && startsWith(bytes, payload, 'Adobe'))
    );
}

/** The JPEG without its metadata (EXIF and its GPS, XMP, other APPn, comments); null for bytes that aren't a JPEG. */
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array | null {
    const found = jpegSegments(bytes);
    if (found === null) {
        return null;
    }
    const kept = found.segments.filter((segment) => keeps(bytes, segment));
    const size =
        2 + kept.reduce((sum, segment) => sum + (segment.end - segment.start), 0) + (bytes.length - found.scan);
    const out = new Uint8Array(size);
    out[0] = 0xff;
    out[1] = 0xd8;
    let at = 2;
    for (const segment of kept) {
        out.set(bytes.subarray(segment.start, segment.end), at);
        at += segment.end - segment.start;
    }
    out.set(bytes.subarray(found.scan), at);
    return out;
}

/** Whether a JPEG still carries metadata that could say where or by whom it was taken. */
export function carriesMetadata(bytes: Uint8Array): boolean {
    const found = jpegSegments(bytes);
    return found === null || found.segments.some((segment) => !keeps(bytes, segment));
}

/** A JPEG's base64 without its metadata; null when it isn't a JPEG. */
export function stripJpegBase64(data: string): string | null {
    const bytes = fromBase64(data);
    const stripped = bytes === null ? null : stripJpegMetadata(bytes);
    return stripped === null ? null : toBase64(stripped);
}
