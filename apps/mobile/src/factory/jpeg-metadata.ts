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

/** A piece of a JPEG between its SOI and its EOI: a marker segment, or a scan's entropy-coded data. */
interface Part {
    readonly kind: 'segment' | 'data';
    /** The segment's marker (0 for data). */
    readonly marker: number;
    readonly start: number;
    readonly end: number;
}

const isRestart = (marker: number) => marker >= 0xd0 && marker <= 0xd7;
/** A frame header (SOF0 to SOF15), which says the picture's size and components; C4, C8 and CC aren't. */
const isFrame = (marker: number) =>
    marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

/**
 * A whole JPEG walked from SOI to EOI: every marker segment, every scan's data, and whether bytes follow
 * the EOI (another image, or anything appended). Null for bytes that aren't a whole JPEG: no SOI, a
 * segment running past the end, a scan before a well-formed frame header (its length 8 + 3 per component,
 * a width), a scan header of the wrong length, a scan with no entropy-coded byte, no scan at all, or no
 * EOI. It checks the structure, not that the entropy-coded data decodes to a picture.
 */
export function jpegParts(bytes: Uint8Array): { parts: Part[]; trailing: boolean } | null {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
        return null;
    }
    const parts: Part[] = [];
    let scans = 0;
    let frame = false;
    let at = 2;
    while (at + 2 <= bytes.length) {
        if (bytes[at] !== 0xff) {
            return null;
        }
        const marker = bytes[at + 1]!;
        if (marker === 0xff) {
            at += 1; // fill byte
            continue;
        }
        if (marker === 0xd9) {
            if (scans === 0) {
                return null;
            }
            parts.push({ kind: 'segment', marker, start: at, end: at + 2 });
            return { parts, trailing: at + 2 < bytes.length };
        }
        if (marker === 0xd8 || marker === 0x00) {
            return null;
        }
        if (isRestart(marker) || marker === 0x01) {
            parts.push({ kind: 'segment', marker, start: at, end: at + 2 });
            at += 2;
            continue;
        }
        if (at + 4 > bytes.length) {
            return null;
        }
        const length = (bytes[at + 2]! << 8) | bytes[at + 3]!;
        if (length < 2 || at + 2 + length > bytes.length) {
            return null;
        }
        parts.push({ kind: 'segment', marker, start: at, end: at + 2 + length });
        at += 2 + length;
        if (isFrame(marker)) {
            // Precision, height, width, then 3 bytes per component; a height of 0 may come later (DNL).
            const components = length >= 8 ? bytes[at - length + 7]! : 0;
            const width = length >= 8 ? (bytes[at - length + 5]! << 8) | bytes[at - length + 6]! : 0;
            if (components < 1 || length !== 8 + 3 * components || width === 0) {
                return null;
            }
            frame = true;
        }
        if (marker !== 0xda) {
            continue;
        }
        // A scan: its header names 1 to 4 components (length 6 + 2 per component), then entropy-coded
        // data runs to the next marker that isn't a stuffed byte (FF 00) or a restart (FF D0 to D7).
        const components = bytes[at - length + 2] ?? 0;
        if (!frame || components < 1 || components > 4 || length !== 6 + 2 * components) {
            return null;
        }
        scans += 1;
        // Fill bytes and restart markers carry no data: a scan needs one entropy-coded byte at least (a plain
        // byte, or FF 00 for an FF).
        let end = at;
        let coded = false;
        while (end + 1 < bytes.length) {
            if (bytes[end] === 0xff) {
                const next = bytes[end + 1]!;
                if (next !== 0x00 && !isRestart(next) && next !== 0xff) {
                    break;
                }
                coded ||= next === 0x00;
                end += next === 0xff ? 1 : 2;
                continue;
            }
            coded = true;
            end += 1;
        }
        if (end + 1 >= bytes.length) {
            return null; // the data runs to the end: no EOI
        }
        if (!coded) {
            return null; // a scan with no data
        }
        parts.push({ kind: 'data', marker: 0, start: at, end });
        at = end;
    }
    return null;
}

/** Whether a part stays: the image's own, JFIF, the ICC profile and Adobe's color transform. */
function keeps(bytes: Uint8Array, part: Part): boolean {
    const { kind, marker, start } = part;
    if (kind === 'data') {
        return true;
    }
    if (marker === 0xfe) {
        return false; // a comment
    }
    if (marker < 0xe0 || marker > 0xef) {
        return true; // tables, frame, scans, restarts, the end: the image itself
    }
    const payload = start + 4;
    return (
        marker === 0xe0 ||
        (marker === 0xe2 && startsWith(bytes, payload, 'ICC_PROFILE\0')) ||
        (marker === 0xee && startsWith(bytes, payload, 'Adobe'))
    );
}

/**
 * The JPEG without its metadata: every APPn segment but JFIF, ICC and Adobe, and every comment, wherever
 * they sit (between scans too), and nothing after its EOI. Null for bytes that aren't a whole JPEG.
 */
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array | null {
    const found = jpegParts(bytes);
    if (found === null) {
        return null;
    }
    const kept = found.parts.filter((part) => keeps(bytes, part));
    const out = new Uint8Array(2 + kept.reduce((sum, part) => sum + (part.end - part.start), 0));
    out[0] = 0xff;
    out[1] = 0xd8;
    let at = 2;
    for (const part of kept) {
        out.set(bytes.subarray(part.start, part.end), at);
        at += part.end - part.start;
    }
    return out;
}

/** Whether a JPEG may still say where or by whom it was taken: dropped segments, bytes after its EOI, or not a whole JPEG. */
export function carriesMetadata(bytes: Uint8Array): boolean {
    const found = jpegParts(bytes);
    return found === null || found.trailing || found.parts.some((part) => !keeps(bytes, part));
}

/** A JPEG's base64 without its metadata; null when it isn't a JPEG. */
export function stripJpegBase64(data: string): string | null {
    const bytes = fromBase64(data);
    const stripped = bytes === null ? null : stripJpegMetadata(bytes);
    return stripped === null ? null : toBase64(stripped);
}
