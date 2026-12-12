import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';

import type { ConfigContext } from 'expo/config';
import { describe, expect, it } from 'vitest';

import appConfig, { FACTORY_ICONS, SOCIO_ICONS } from '../../app.config';
import theme from '../../src/theme/generated/theme.json';

// The Factory app's icon is Rulo, the lizard, on the theme's dark screen color (scripts/locals/app-icon.mjs
// --factory), so it is never confused with Socio's crab on cream. Only the Factory variant takes it:
// Socio's three variants keep their icons, and the files they point at are never rendered over.

const root = join(__dirname, '../..');
const config = (variant: string) => {
    const before = process.env.APP_VARIANT;
    process.env.APP_VARIANT = variant;
    try {
        return appConfig({ config: {} } as ConfigContext);
    } finally {
        if (before === undefined) {
            delete process.env.APP_VARIANT;
        } else {
            process.env.APP_VARIANT = before;
        }
    }
};

/** The options of a plugin the config lists as `[name, options]`. */
function pluginOptions(variant: string, name: string): Record<string, unknown> {
    const entry = (config(variant).plugins ?? []).find((plugin) => Array.isArray(plugin) && plugin[0] === name);
    return (Array.isArray(entry) ? entry[1] : {}) as Record<string, unknown>;
}

function icons(variant: string) {
    const built = config(variant);
    const splash = pluginOptions(variant, 'expo-splash-screen');
    return {
        app: built.icon,
        ios: built.ios?.icon,
        adaptive: built.android?.adaptiveIcon?.foregroundImage,
        adaptiveBackground: built.android?.adaptiveIcon?.backgroundColor,
        splash: splash.image,
        splashDark: (splash.dark as { image: string }).image,
        notification: pluginOptions(variant, 'expo-notifications').icon,
    };
}

function png(bytes: Buffer) {
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    const colorType = bytes[25];
    let transparency = false;
    for (let at = 8; at < bytes.length;) {
        const length = bytes.readUInt32BE(at);
        transparency ||= bytes.toString('latin1', at + 4, at + 8) === 'tRNS';
        at += length + 12;
    }
    return {
        width: bytes.readUInt32BE(16),
        height: bytes.readUInt32BE(20),
        alpha: colorType === 4 || colorType === 6 || transparency,
    };
}

/** The alpha channel of an 8-bit, non-interlaced RGBA PNG (what the renderer writes), one byte a pixel. */
function alphaOf(bytes: Buffer) {
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    expect([bytes[24], bytes[25], bytes[28]], 'an 8-bit, non-interlaced RGBA PNG').toEqual([8, 6, 0]);
    const parts: Buffer[] = [];
    for (let at = 8; at < bytes.length;) {
        const length = bytes.readUInt32BE(at);
        if (bytes.toString('latin1', at + 4, at + 8) === 'IDAT') {
            parts.push(bytes.subarray(at + 8, at + 8 + length));
        }
        at += length + 12;
    }
    const raw = inflateSync(Buffer.concat(parts));
    const stride = width * 4;
    const rows: Buffer[] = [];
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)];
        const row = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
        const up = rows[y - 1] ?? Buffer.alloc(stride);
        for (let x = 0; x < stride; x++) {
            const left = x >= 4 ? row[x - 4]! : 0;
            const upLeft = x >= 4 ? up[x - 4]! : 0;
            const predictor =
                filter === 1
                    ? left
                    : filter === 2
                      ? up[x]!
                      : filter === 3
                        ? (left + up[x]!) >> 1
                        : filter === 4
                          ? paeth(left, up[x]!, upLeft)
                          : 0;
            row[x] = (row[x]! + predictor) & 255;
        }
        rows.push(row);
    }
    return { width, height, alpha: (x: number, y: number) => rows[y]![x * 4 + 3]! };
}

function paeth(a: number, b: number, c: number) {
    const p = a + b - c;
    const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

const sha256 = (path: string) =>
    createHash('sha256')
        .update(readFileSync(join(root, path)))
        .digest('hex');

describe('the Factory app’s icons', () => {
    it('are Rulo’s, from assets/factory, on the theme’s dark screen color', () => {
        expect(icons('factory')).toEqual({
            app: FACTORY_ICONS.app,
            ios: FACTORY_ICONS.ios,
            adaptive: FACTORY_ICONS.adaptive,
            adaptiveBackground: theme.dark.colors.screen,
            splash: FACTORY_ICONS.app,
            splashDark: FACTORY_ICONS.app,
            notification: FACTORY_ICONS.notification,
        });
        for (const path of Object.values(FACTORY_ICONS).filter((value) => value.startsWith('./'))) {
            expect(path, path).toMatch(/^\.\/assets\/factory\//);
        }
    });

    it('keep the adaptive foreground inside the circle every launcher mask shows', () => {
        // Launchers mask the 108 dp adaptive icon to as little as a circle of 72 dp: the Local must stay inside it.
        const { width, height, alpha } = alphaOf(readFileSync(join(root, FACTORY_ICONS.adaptive)));
        const limit = (width * 72) / 108 / 2;
        let farthest = 0;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                if (alpha(x, y) > 0) {
                    farthest = Math.max(farthest, Math.hypot(x + 0.5 - width / 2, y + 0.5 - height / 2));
                }
            }
        }
        expect(farthest).toBeGreaterThan(0);
        expect(farthest).toBeLessThanOrEqual(limit);
    });

    it('are rendered as each store and Android need them', () => {
        const read = (path: string) => png(readFileSync(join(root, path)));
        // App Store Connect: 1024 px and no alpha channel.
        expect(read(FACTORY_ICONS.ios)).toEqual({ width: 1024, height: 1024, alpha: false });
        // Clear around the Local, so the background color shows through; the notification is a white silhouette on clear.
        expect(read(FACTORY_ICONS.adaptive)).toEqual({ width: 512, height: 512, alpha: true });
        expect(read(FACTORY_ICONS.notification)).toEqual({ width: 96, height: 96, alpha: true });
        expect(read(FACTORY_ICONS.app).width).toBe(512);
    });
});

describe('Socio’s icons', () => {
    it('stay the crab’s in all three variants, whatever the Factory app uses', () => {
        for (const variant of ['production', 'preview', 'development']) {
            expect(icons(variant), variant).toEqual({
                app: SOCIO_ICONS.app,
                ios: SOCIO_ICONS.ios,
                adaptive: SOCIO_ICONS.adaptive,
                adaptiveBackground: '#F5EBD6',
                splash: SOCIO_ICONS.app,
                splashDark: SOCIO_ICONS.app,
                notification: SOCIO_ICONS.notification,
            });
            expect(Object.values(icons(variant)).join(' '), variant).not.toContain('factory');
        }
        expect(SOCIO_ICONS).toEqual({
            app: './assets/icon-512.png',
            ios: './assets/icon-ios-1024.png',
            adaptive: './assets/icon-maskable-512.png',
            adaptiveBackground: '#F5EBD6',
            notification: './assets/notification-icon.png',
        });
    });

    it('are the files they were: rendering the Factory app’s icons never touches them', () => {
        expect({
            'assets/icon-512.png': sha256('assets/icon-512.png'),
            'assets/icon-ios-1024.png': sha256('assets/icon-ios-1024.png'),
            'assets/icon-maskable-512.png': sha256('assets/icon-maskable-512.png'),
            'assets/notification-icon.png': sha256('assets/notification-icon.png'),
        }).toEqual({
            'assets/icon-512.png': 'd3a761e80f60b32d8e2eb66aeca0b073af6b45ea7791885b14c97ee0d5bc4aa4',
            'assets/icon-ios-1024.png': '3dd15069b89de0de494415cb7874b7d67430c40cdbb616bc3ae7f7e9dfc5f515',
            'assets/icon-maskable-512.png': 'ee129af839427bfa30170e2a8e41a6e9ed19c94ebee337da38f2aaeac704cadc',
            'assets/notification-icon.png': 'a108aff8150194333e83bdbda148f2d395985bda01c5fda5d6d37942e022197e',
        });
    });
});
