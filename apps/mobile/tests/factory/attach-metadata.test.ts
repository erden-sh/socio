import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

// The composer's pictures leave the phone with no metadata (jpeg-metadata.ts): the fixture JPEG, a
// real one carrying EXIF with a GPS block, a camera make and a comment, goes through the app's resize
// and re-encode with the encoder at its worst, and the fixture broker refuses a JPEG that still
// carries metadata, which is how the simulator's flow proves it for a real sample photo.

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

const { carriesMetadata, fromBase64, stripJpegBase64 } = await import('../../src/factory/jpeg-metadata');
const { prepareImage } = await import('../../src/factory/attach-image');
const { createFixtureBroker } = await import('../../src/factory/dev/fixture-broker');
const { uploadSessionImage } = await import('../../src/net/factory/sessions');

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
