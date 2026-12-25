import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

import { readClipboardImage, writePastedImage } from '../platform/pasted-image';

import { fitResize, fitsUpload, JPEG_QUALITIES, type PrepareResult } from './attach-rules';
import { stripJpegBase64 } from './jpeg-metadata';

// The phone's half of a reply's pictures (attach-rules.ts has the rules):
// - Photos is the system photo picker (PHPicker on iOS 14 and later, the Photo Picker on Android),
//   which asks for no access to the library: never `requestMediaLibraryPermissionsAsync`, and no
//   purpose string (`photosPermission: false` in app.config.ts).
// - Paste reads the clipboard's picture only on the tap (`getImageAsync`): iOS may ask "Allow Paste"
//   then, Android shows its clipboard toast.
// - Each picture is rendered again by expo-image-manipulator as JPEG, its long edge at most
//   LONG_EDGE_PX, at lower qualities until it fits the broker's cap, then stripped of every piece of
//   metadata (jpeg-metadata.ts: EXIF and its GPS, XMP, comments). Every file the manipulator or the
//   picker writes is deleted at once; only the base64 stays, in memory.

const removeQuietly = (uri: string) => {
    try {
        const file = new File(uri);
        if (file.exists) {
            file.delete();
        }
    } catch {
        // The picker cache's sweep (clearPickerCache) takes it later.
    }
};

/** A picture at `uri` as JPEG that fits the cap. */
export async function prepareImage(uri: string): Promise<PrepareResult> {
    const context = ImageManipulator.manipulate(uri);
    try {
        let image = await context.renderAsync();
        const resize = fitResize(image.width, image.height);
        if (resize !== null) {
            image.release();
            context.resize(resize);
            image = await context.renderAsync();
        }
        try {
            for (const compress of JPEG_QUALITIES) {
                const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress, base64: true });
                removeQuietly(saved.uri);
                // No metadata leaves the phone (EXIF and its GPS, XMP, comments), whatever the platform's
                // encoder kept: the picture goes on to a Claude session (jpeg-metadata.ts).
                const data = stripJpegBase64(saved.base64 ?? '');
                if (data === null) {
                    return { kind: 'failed' };
                }
                if (fitsUpload(data)) {
                    return {
                        kind: 'ready',
                        image: { mediaType: 'image/jpeg', data, width: saved.width, height: saved.height },
                    };
                }
            }
            return { kind: 'too-large' };
        } finally {
            image.release();
        }
    } catch (error) {
        console.warn('[factory] a picture was not prepared', error);
        return { kind: 'failed' };
    } finally {
        context.release();
    }
}

/** One picture from the system photo picker, which asks for no library access. */
export async function pickPhoto(): Promise<PrepareResult> {
    let result: ImagePicker.ImagePickerResult;
    try {
        result = await ImagePicker.launchImageLibraryAsync({
            mediaTypes: ['images'],
            quality: 1,
            exif: false,
            allowsMultipleSelection: false,
        });
    } catch (error) {
        console.warn('[factory] the photo picker failed', error);
        return { kind: 'failed' };
    }
    const asset = result.canceled ? undefined : result.assets[0];
    if (asset === undefined) {
        return { kind: 'cancelled' };
    }
    try {
        return await prepareImage(asset.uri);
    } finally {
        removeQuietly(asset.uri);
    }
}

/** The clipboard's picture, read only now (the tap), through a temporary file deleted at once. */
export async function pastePhoto(): Promise<PrepareResult> {
    let file: { readonly uri: string } | null = null;
    try {
        const image = await readClipboardImage();
        if (image === null) {
            return { kind: 'none' };
        }
        file = await writePastedImage(image, `factory-paste-${Date.now()}.png`);
        return await prepareImage(file.uri);
    } catch (error) {
        console.warn('[factory] the clipboard was not read', error);
        return { kind: 'failed' };
    } finally {
        if (file !== null) {
            removeQuietly(file.uri);
        }
    }
}
