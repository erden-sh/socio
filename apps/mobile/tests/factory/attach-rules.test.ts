import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
    ATTACH_FAILED,
    ATTACH_OFFLINE,
    ATTACH_QUOTA,
    ATTACH_TOO_LARGE,
    base64Bytes,
    fitResize,
    fitsUpload,
    LONG_EDGE_PX,
    prepareFailureText,
    UPLOAD_MAX_BYTES,
    uploadDraft,
    uploadFailureText,
} from '../../src/factory/attach-rules';
import { createFixtureBroker } from '../../src/factory/dev/fixture-broker';
import { replyToSession, uploadSessionImage } from '../../src/net/factory/sessions';
import { BrokerError, BrokerUnreachableError } from '../../src/net/factory/waiting';

// A reply's pictures (board S2's +, socio-plugins#285): the size they are made to fit, what each
// refusal says, uploading only what has no id yet, the fixture broker's routes as the broker's, and
// that the app never asks for the photo library.

const APP = join(import.meta.dirname, '../..');

describe('fitting a picture', () => {
    it('brings the long edge down to 1568 px, keeping the side, and leaves a picture that fits', () => {
        expect(LONG_EDGE_PX).toBe(1568);
        expect(fitResize(4032, 3024)).toEqual({ width: 1568 });
        expect(fitResize(1170, 2532)).toEqual({ height: 1568 });
        expect(fitResize(2000, 2000)).toEqual({ width: 1568 });
        expect(fitResize(1568, 1000)).toBeNull();
        expect(fitResize(800, 600)).toBeNull();
    });

    it("counts base64's bytes, and holds them to the broker's 640 KiB", () => {
        expect(base64Bytes('AAAA')).toBe(3);
        expect(base64Bytes('AAA=')).toBe(2);
        expect(base64Bytes('AA==')).toBe(1);
        expect(UPLOAD_MAX_BYTES).toBe(640 * 1024);
        // 218,452 groups of 4 characters: 655,356 bytes, just under; 218,454 groups: 655,362, just over.
        expect(fitsUpload('A'.repeat(4 * 218_452))).toBe(true);
        expect(fitsUpload('A'.repeat(4 * 218_454))).toBe(false);
        expect(fitsUpload('')).toBe(false);
    });
});

describe('what a refusal says', () => {
    it("words the broker's 413s, no answer, and anything else, never the broker's own text", () => {
        expect(uploadFailureText(new BrokerError(413, 'image too large to send'))).toBe(ATTACH_TOO_LARGE);
        expect(
            uploadFailureText(
                new BrokerError(413, 'this session has too many attachments; they are removed when the session ends'),
            ),
        ).toBe(ATTACH_QUOTA);
        expect(uploadFailureText(new BrokerUnreachableError())).toBe(ATTACH_OFFLINE);
        expect(uploadFailureText(new BrokerError(400, 'no session s-9'))).toBe(ATTACH_FAILED);
        expect(uploadFailureText(new BrokerError(413, 'something else'))).toBe(ATTACH_FAILED);
        expect(uploadFailureText(new Error('x'))).toBe(ATTACH_FAILED);
    });

    it('says nothing for a canceled picker, and why for the rest', () => {
        expect(prepareFailureText({ kind: 'cancelled' })).toBeNull();
        expect(prepareFailureText({ kind: 'none' })).toBe('There is no picture to paste.');
        expect(prepareFailureText({ kind: 'too-large' })).toBe('This picture is too large to send, even made smaller.');
        expect(prepareFailureText({ kind: 'failed' })).toBe("That picture couldn't be read.");
    });
});

describe('uploading a draft', () => {
    const image = { mediaType: 'image/jpeg' as const, data: 'AAAA', width: 1, height: 1 };

    it('uploads only the pictures with no id yet, in order, keeping each id as it comes', async () => {
        const upload = vi.fn().mockResolvedValueOnce('b').mockResolvedValueOnce('c');
        const kept: [string, string][] = [];
        const ids = await uploadDraft(
            [
                { key: 'one', image, attachment: 'a' },
                { key: 'two', image, attachment: null },
                { key: 'three', image, attachment: null },
            ],
            upload,
            (key, id) => kept.push([key, id]),
        );
        expect(ids).toEqual(['a', 'b', 'c']);
        expect(upload).toHaveBeenCalledTimes(2);
        expect(kept).toEqual([
            ['two', 'b'],
            ['three', 'c'],
        ]);
    });

    it('stops at the first failure, keeping the ids that came before it', async () => {
        const upload = vi.fn().mockResolvedValueOnce('b').mockRejectedValueOnce(new BrokerError(413, 'x'));
        const kept: string[] = [];
        await expect(
            uploadDraft(
                [
                    { key: 'two', image, attachment: null },
                    { key: 'three', image, attachment: null },
                    { key: 'four', image, attachment: null },
                ],
                upload,
                (key) => kept.push(key),
            ),
        ).rejects.toThrow(BrokerError);
        expect(kept).toEqual(['two']);
        expect(upload).toHaveBeenCalledTimes(2);
    });
});

describe("the fixture broker's picture routes (as factory/broker/src/uploads.ts)", () => {
    const session = { id: 's-1' };
    const jpeg = { mediaType: 'image/jpeg', data: 'AAAA' };

    it('takes a picture for a session it shows, and a reply naming only the ids that session holds', async () => {
        const broker = createFixtureBroker(() => 0);
        const id = await uploadSessionImage(broker, session, jpeg);
        expect(id).toMatch(/^[0-9a-f]{32}$/);
        await expect(replyToSession(broker, session, '', [id])).resolves.toBeUndefined();
        await expect(replyToSession(broker, { id: 's-2' }, 'x', [id])).rejects.toMatchObject({ status: 404 });
        await expect(uploadSessionImage(broker, { id: 's-nope' }, jpeg)).rejects.toMatchObject({ status: 400 });
    });

    it('refuses a picture over 640 KiB, a fifth attachment, and the session past its quota with 413s', async () => {
        const broker = createFixtureBroker(() => 0);
        const big = { mediaType: 'image/jpeg', data: 'A'.repeat(4 * 218_454) };
        await expect(uploadSessionImage(broker, session, big)).rejects.toMatchObject({
            status: 413,
            message: 'image too large to send',
        });
        await expect(replyToSession(broker, session, 'x', ['a', 'b', 'c', 'd', 'e'])).rejects.toMatchObject({
            status: 400,
        });
        const most = { mediaType: 'image/png', data: 'A'.repeat(4 * 218_452) };
        for (let index = 0; index < 8; index++) {
            await uploadSessionImage(broker, session, most);
        }
        await expect(uploadSessionImage(broker, session, most)).rejects.toMatchObject({
            status: 413,
            message: expect.stringContaining('too many attachments'),
        });
    });
});

describe('no photo-library access', () => {
    it('uses only the system picker: no library permission is asked for, and the config ships no purpose string', () => {
        const source = readFileSync(join(APP, 'src/factory/attach-image.ts'), 'utf8');
        const code = source
            .split('\n')
            .filter((line) => !line.trimStart().startsWith('//'))
            .join('\n');
        expect(code).toContain('launchImageLibraryAsync');
        expect(code).not.toMatch(/MediaLibraryPermissions|requestCameraPermissions|launchCameraAsync/);
        const config = readFileSync(join(APP, 'app.config.ts'), 'utf8');
        expect(config).toContain('photosPermission: false');
        expect(config).not.toContain('NSPhotoLibraryUsageDescription');
    });
});
