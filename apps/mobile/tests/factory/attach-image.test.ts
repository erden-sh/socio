import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

// The composer's + (board S2) reads pictures only through the system photo picker, which asks for no
// library access: no permission request, and no photo-library purpose string in the app's config.

const APP = join(import.meta.dirname, '../..');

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
