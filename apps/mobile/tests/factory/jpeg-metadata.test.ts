import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
    carriesMetadata,
    fromBase64,
    jpegParts,
    stripJpegBase64,
    stripJpegMetadata,
    toBase64,
} from '../../src/factory/jpeg-metadata';

// A reply's pictures go on to a Claude session, an outside service, so a photo's location must never
// travel with it (jpeg-metadata.ts). The fixtures are real JPEGs made with Pillow: exif-gps.jpg carries
// EXIF with a GPS block (made-up coordinates), a camera make and a comment; progressive.jpg has ten
// scans and no metadata, for metadata hidden between scans and after the end (Sol r1 on #496).

const fixture = (name: string) => new Uint8Array(readFileSync(join(import.meta.dirname, '../fixtures', name)));
const FIXTURE = fixture('exif-gps.jpg');
const PROGRESSIVE = fixture('progressive.jpg');
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');
const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));
/** The GPS IFD pointer tag (0x8825) as the fixture's big-endian TIFF (`MM`) writes it. */
const GPS_TAG = '\x88\x25';

/** A JPEG's marker segments in order. */
const markers = (bytes: Uint8Array) =>
    jpegParts(bytes)!
        .parts.filter((part) => part.kind === 'segment')
        .map((part) => part.marker);
/** Where each scan header (SOS) starts. */
const scans = (bytes: Uint8Array) =>
    jpegParts(bytes)!
        .parts.filter((part) => part.marker === 0xda)
        .map((part) => part.start);
/** The fixture's own EXIF segment (APP1), whole. */
const EXIF_SEGMENT = (() => {
    const part = jpegParts(FIXTURE)!.parts.find((each) => each.marker === 0xe1)!;
    return FIXTURE.subarray(part.start, part.end);
})();
/** A segment for a test JPEG: its marker and payload. */
const segment = (marker: number, payload: string) => {
    const body = Buffer.from(payload, 'latin1');
    return Buffer.concat([Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff]), body]);
};
const join3 = (...pieces: (Uint8Array | Buffer)[]) =>
    new Uint8Array(Buffer.concat(pieces.map((each) => Buffer.from(each))));

describe('the fixtures', () => {
    it('exif-gps.jpg carries EXIF with a GPS block, a camera make and a comment', () => {
        const shown = text(FIXTURE);
        expect(markers(FIXTURE)).toContain(0xe1);
        expect(shown).toContain('Exif\0\0');
        expect(shown).toContain(GPS_TAG);
        expect(shown).toContain('ExampleCam');
        expect(shown).toContain('taken at home');
        expect(carriesMetadata(FIXTURE)).toBe(true);
    });

    it('progressive.jpg is whole, with ten scans and no metadata', () => {
        expect(scans(PROGRESSIVE)).toHaveLength(10);
        expect(carriesMetadata(PROGRESSIVE)).toBe(false);
        expect(same(stripJpegMetadata(PROGRESSIVE)!, PROGRESSIVE)).toBe(true);
    });
});

describe('stripping', () => {
    it('drops EXIF with its GPS, and the comment, keeping the image exactly', () => {
        const stripped = stripJpegMetadata(FIXTURE)!;
        const shown = text(stripped);
        expect(markers(stripped)).not.toContain(0xe1);
        expect(shown).not.toContain('Exif');
        expect(shown).not.toContain(GPS_TAG);
        expect(shown).not.toContain('ExampleCam');
        expect(shown).not.toContain('taken at home');
        expect(carriesMetadata(stripped)).toBe(false);
        // From the first scan on (the picture's pixels, then the end), byte for byte the original's.
        expect(same(stripped.subarray(scans(stripped)[0]), FIXTURE.subarray(scans(FIXTURE)[0]))).toBe(true);
        expect(markers(stripped)).toEqual(markers(FIXTURE).filter((marker) => marker !== 0xe1 && marker !== 0xfe));
        expect(same(stripJpegMetadata(stripped)!, stripped)).toBe(true);
    });

    it('drops XMP and other APPn segments, keeps JFIF, the ICC profile and Adobe', () => {
        const first = scans(FIXTURE)[0]!;
        const made = join3(
            FIXTURE.subarray(0, 2),
            segment(0xe0, 'JFIF\0\x01\x01\0\0\x01\0\x01\0\0'),
            segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><exif:GPSLatitude>12,34N</exif:GPSLatitude>'),
            segment(0xe2, 'ICC_PROFILE\0\x01\x01profile'),
            segment(0xe2, 'MPF\0other'),
            segment(0xed, 'Photoshop 3.0\0IPTC'),
            segment(0xee, 'Adobe\0\x64\0\0\0\0\x01'),
            segment(0xfe, 'a comment'),
            // The fixture's own tables and frame (its APP0 and APP1 skipped), then its scan to the end.
            FIXTURE.subarray(jpegParts(FIXTURE)!.parts.find((part) => part.marker === 0xdb)!.start, first),
            FIXTURE.subarray(first),
        );
        const stripped = stripJpegMetadata(made)!;
        expect(markers(stripped).filter((marker) => marker >= 0xe0 && marker <= 0xef)).toEqual([0xe0, 0xe2, 0xee]);
        expect(markers(stripped)).not.toContain(0xfe);
        expect(text(stripped)).toContain('ICC_PROFILE');
        expect(text(stripped)).not.toContain('GPSLatitude');
        expect(text(stripped)).not.toContain('IPTC');
        expect(carriesMetadata(made)).toBe(true);
        expect(carriesMetadata(stripped)).toBe(false);
    });

    it('drops EXIF and a comment hidden between the scans of a progressive JPEG (Sol r1)', () => {
        const second = scans(PROGRESSIVE)[1]!;
        const hidden = join3(
            PROGRESSIVE.subarray(0, second),
            EXIF_SEGMENT,
            segment(0xfe, 'taken at home'),
            PROGRESSIVE.subarray(second),
        );
        expect(scans(hidden)).toHaveLength(10);
        expect(carriesMetadata(hidden)).toBe(true);
        const stripped = stripJpegMetadata(hidden)!;
        expect(same(stripped, PROGRESSIVE)).toBe(true);
        expect(carriesMetadata(stripped)).toBe(false);
    });

    it('drops whatever follows the end: another image with its EXIF, or appended bytes (Sol r1)', () => {
        for (const after of [FIXTURE, new Uint8Array(Buffer.from('GPS 12,34N'))]) {
            const appended = join3(PROGRESSIVE, after);
            expect(carriesMetadata(appended)).toBe(true);
            expect(same(stripJpegMetadata(appended)!, PROGRESSIVE)).toBe(true);
        }
    });

    it('refuses bytes that are not a whole JPEG (Sol r1, r2, r3)', () => {
        const first = scans(FIXTURE)[0]!;
        const fixtureParts = jpegParts(FIXTURE)!.parts;
        const frame = fixtureParts.find((part) => part.marker === 0xc0)!;
        const data = fixtureParts.find((part) => part.kind === 'data')!;
        const withoutFrame = join3(FIXTURE.subarray(0, frame.start), FIXTURE.subarray(frame.end));
        const withoutData = join3(FIXTURE.subarray(0, data.start), FIXTURE.subarray(data.end));
        const dataFor = (stand: number[]) =>
            join3(FIXTURE.subarray(0, data.start), new Uint8Array(stand), FIXTURE.subarray(data.end));
        const onlyFill = dataFor([0xff]);
        const onlyRestart = dataFor([0xff, 0xd0]);
        const emptyFrame = join3(
            FIXTURE.subarray(0, frame.start),
            new Uint8Array([0xff, 0xc0, 0x00, 0x02]),
            FIXTURE.subarray(frame.end),
        );
        const sosLength = (FIXTURE[first + 2]! << 8) | FIXTURE[first + 3]!;
        for (const broken of [
            new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
            FIXTURE.subarray(0, 30),
            FIXTURE.subarray(0, FIXTURE.length - 2), // no EOI
            FIXTURE.subarray(0, first + 2 + sosLength), // cut right after the scan header
            new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02]),
            new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), // an end with no scan
            new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0xff, 0xd9]), // a scan, no frame, no data (Sol r2)
            withoutFrame, // the fixture with its frame header taken out (Sol r2)
            withoutData, // the fixture with its scan's data taken out (Sol r2)
            onlyFill, // its scan's data a fill byte alone (Sol r3)
            onlyRestart, // its scan's data a restart marker alone (Sol r3)
            emptyFrame, // its frame header an empty segment (Sol r3)
        ]) {
            expect(jpegParts(broken)).toBeNull();
            expect(stripJpegMetadata(broken)).toBeNull();
            expect(carriesMetadata(broken)).toBe(true);
        }
        expect(stripJpegBase64('not base64!')).toBeNull();
        expect(stripJpegBase64(Buffer.from(FIXTURE.subarray(0, FIXTURE.length - 2)).toString('base64'))).toBeNull();
    });

    it("reads and writes base64 as Node's own does", () => {
        for (const length of [0, 1, 2, 3, 4, 5, 255, 1000]) {
            const bytes = new Uint8Array(Array.from({ length }, (_, index) => (index * 37 + 11) & 0xff));
            const encoded = Buffer.from(bytes).toString('base64');
            expect(toBase64(bytes)).toBe(encoded);
            expect(same(fromBase64(encoded)!, bytes)).toBe(true);
        }
        expect(fromBase64('abc')).toBeNull();
        expect(fromBase64('ab=c')).toBeNull();
    });
});
