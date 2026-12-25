import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

// A reply's pictures go on to a Claude session, an outside service, so a photo's location must never
// travel with it (jpeg-metadata.ts). The fixture is a real JPEG made with Pillow, carrying EXIF with a
// GPS block (made-up coordinates), a camera make and a comment. After the app's resize and re-encode,
// the bytes it uploads hold none of them, even when the platform's encoder keeps everything.

const FIXTURE = new Uint8Array(readFileSync(join(import.meta.dirname, '../fixtures/exif-gps.jpg')));
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');
/** The GPS IFD pointer tag (0x8825) as the fixture's big-endian TIFF (`MM`) writes it. */
const GPS_TAG = '\x88\x25';

// The re-encode at its worst: the manipulator hands back the picture with every byte of its metadata.
vi.mock('expo-image-manipulator', () => ({
    SaveFormat: { JPEG: 'jpeg' },
    ImageManipulator: {
        manipulate: () => ({
            resize: () => undefined,
            release: () => undefined,
            renderAsync: () =>
                Promise.resolve({
                    width: 32,
                    height: 24,
                    release: () => undefined,
                    saveAsync: () =>
                        Promise.resolve({
                            uri: 'file:///cache/ImageManipulator/out.jpg',
                            width: 32,
                            height: 24,
                            base64: Buffer.from(FIXTURE).toString('base64'),
                        }),
                }),
        }),
    },
}));
vi.mock('expo-file-system', () => ({
    File: class {
        exists = false;
        delete() {}
    },
}));
vi.mock('expo-image-picker', () => ({}));
vi.mock('../../src/platform/pasted-image', () => ({}));

const { carriesMetadata, fromBase64, jpegSegments, stripJpegBase64, stripJpegMetadata, toBase64 } =
    await import('../../src/factory/jpeg-metadata');
const { prepareImage } = await import('../../src/factory/attach-image');
const { createFixtureBroker } = await import('../../src/factory/dev/fixture-broker');
const { uploadSessionImage } = await import('../../src/net/factory/sessions');

/** A segment for a test JPEG: its marker and payload. */
const segment = (marker: number, payload: string) => {
    const body = Buffer.from(payload, 'latin1');
    return Buffer.concat([Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff]), body]);
};

describe('the fixture', () => {
    it('is a JPEG carrying EXIF with a GPS block, a camera make and a comment', () => {
        const shown = text(FIXTURE);
        expect(jpegSegments(FIXTURE)?.segments.map((each) => each.marker)).toContain(0xe1);
        expect(shown).toContain('Exif\0\0');
        expect(shown).toContain(GPS_TAG);
        expect(shown).toContain('ExampleCam');
        expect(shown).toContain('taken at home');
        expect(carriesMetadata(FIXTURE)).toBe(true);
    });
});

describe('stripping', () => {
    it('drops EXIF with its GPS, and the comment, keeping the image exactly', () => {
        const stripped = stripJpegMetadata(FIXTURE)!;
        const shown = text(stripped);
        expect(jpegSegments(stripped)?.segments.map((each) => each.marker)).not.toContain(0xe1);
        expect(shown).not.toContain('Exif');
        expect(shown).not.toContain(GPS_TAG);
        expect(shown).not.toContain('ExampleCam');
        expect(shown).not.toContain('taken at home');
        expect(carriesMetadata(stripped)).toBe(false);
        // The scan (the picture's pixels) and everything after it are byte for byte the original's.
        const scan = jpegSegments(FIXTURE)!.scan;
        expect(
            Buffer.from(stripped.subarray(jpegSegments(stripped)!.scan)).equals(Buffer.from(FIXTURE.subarray(scan))),
        ).toBe(true);
        // The tables and the frame stay; stripping again changes nothing.
        const markers = (bytes: Uint8Array) => jpegSegments(bytes)!.segments.map((each) => each.marker);
        expect(markers(stripped)).toEqual(markers(FIXTURE).filter((marker) => marker !== 0xe1 && marker !== 0xfe));
        expect(Buffer.from(stripJpegMetadata(stripped)!).equals(Buffer.from(stripped))).toBe(true);
    });

    it('drops XMP and other APPn segments, keeps JFIF, the ICC profile and Adobe', () => {
        const scan = FIXTURE.subarray(jpegSegments(FIXTURE)!.scan);
        const made = new Uint8Array(
            Buffer.concat([
                Buffer.from([0xff, 0xd8]),
                segment(0xe0, 'JFIF\0\x01\x01\0\0\x01\0\x01\0\0'),
                segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><exif:GPSLatitude>12,34N</exif:GPSLatitude>'),
                segment(0xe2, 'ICC_PROFILE\0\x01\x01profile'),
                segment(0xe2, 'MPF\0other'),
                segment(0xed, 'Photoshop 3.0\0IPTC'),
                segment(0xee, 'Adobe\0\x64\0\0\0\0\x01'),
                segment(0xfe, 'a comment'),
                Buffer.from(scan),
            ]),
        );
        const stripped = stripJpegMetadata(made)!;
        expect(jpegSegments(stripped)!.segments.map((each) => each.marker)).toEqual([0xe0, 0xe2, 0xee]);
        expect(text(stripped)).toContain('ICC_PROFILE');
        expect(text(stripped)).not.toContain('GPSLatitude');
        expect(text(stripped)).not.toContain('IPTC');
        expect(carriesMetadata(made)).toBe(true);
        expect(carriesMetadata(stripped)).toBe(false);
    });

    it('refuses bytes that are not a whole JPEG', () => {
        expect(stripJpegMetadata(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
        expect(stripJpegMetadata(FIXTURE.subarray(0, 30))).toBeNull();
        expect(stripJpegBase64('not base64!')).toBeNull();
        expect(carriesMetadata(new Uint8Array([1, 2, 3]))).toBe(true);
    });

    it("reads and writes base64 as Node's own does", () => {
        for (const length of [0, 1, 2, 3, 4, 5, 255, 1000]) {
            const bytes = new Uint8Array(Array.from({ length }, (_, index) => (index * 37 + 11) & 0xff));
            const encoded = Buffer.from(bytes).toString('base64');
            expect(toBase64(bytes)).toBe(encoded);
            expect(Buffer.from(fromBase64(encoded)!).equals(Buffer.from(bytes))).toBe(true);
        }
        expect(fromBase64('abc')).toBeNull();
        expect(fromBase64('ab=c')).toBeNull();
    });
});

describe("the app's resize and re-encode", () => {
    it('uploads no EXIF or GPS even when the encoder kept them', async () => {
        const result = await prepareImage('file:///picked.jpg');
        expect(result.kind).toBe('ready');
        const data = result.kind === 'ready' ? result.image.data : '';
        const bytes = fromBase64(data)!;
        expect(carriesMetadata(bytes)).toBe(false);
        expect(text(bytes)).not.toContain('Exif');
        expect(text(bytes)).not.toContain(GPS_TAG);
        expect(text(bytes)).not.toContain('taken at home');
    });
});

describe("the fixture broker holds the app's rule", () => {
    it('refuses a JPEG that still carries metadata, and takes it stripped', async () => {
        const broker = createFixtureBroker(() => 0);
        const raw = Buffer.from(FIXTURE).toString('base64');
        await expect(
            uploadSessionImage(broker, { id: 's-1' }, { mediaType: 'image/jpeg', data: raw }),
        ).rejects.toMatchObject({
            status: 400,
            message: expect.stringContaining('metadata'),
        });
        await expect(
            uploadSessionImage(broker, { id: 's-1' }, { mediaType: 'image/jpeg', data: stripJpegBase64(raw)! }),
        ).resolves.toMatch(/^[0-9a-f]{32}$/);
    });
});
