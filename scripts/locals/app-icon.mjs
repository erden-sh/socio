// The app's icon is a Local on the brand's paper tile: this crops one's rest
// pose to a square, writes it as public/favicon.svg (rounded, the browser
// tab's icon) and renders the installed app's icons into public/icons
// (CB-113): 192 and 512 as the favicon is; a maskable 512 and Apple's 180
// full-bleed, the Local smaller so the system's mask never cuts it. It also
// renders the native app's App Store icon (apps/mobile/assets): 1024 px,
// full-bleed and opaque, as App Store Connect requires. The files are
// committed; run it again when the art changes.
//
//   node scripts/locals/app-icon.mjs [character]   (default sebas)
//   node scripts/locals/app-icon.mjs --factory [character]   (default rulo)
//
// `--factory` renders the Factory app's icons instead, so the two apps are never confused: the
// Local on the dark screen color (the theme's, not the paper tile), into apps/mobile/assets/factory:
// the iOS 1024 px (opaque), a rounded 512 (the splash), the Android adaptive foreground (the
// background is a color in app.config.ts) and the notification silhouette (white on clear, 96 px).
// It writes nothing else: Socio's icons and the web's stay as they are.
import { readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { chromium } from 'playwright';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const factory = args.includes('--factory');
const character = args.find((arg) => !arg.startsWith('--')) ?? (factory ? 'rulo' : 'sebas');
/** The Factory app's tile: the theme's dark screen color (src/theme/generated/theme.json), distinct from Socio's cream. */
const FACTORY_TILE = JSON.parse(readFileSync(join(root, 'apps/mobile/src/theme/generated/theme.json'), 'utf8')).dark
    .colors.screen;
let art = readFileSync(join(root, 'packages/client/src/locals/art', `${character}.svg`), 'utf8');

const browser = await chromium.launch();
const page = await browser.newPage();
if (factory) {
    // The Local as the web app draws him at rest: the rig's still pose over the art (rest-entry.ts),
    // bundled as scripts/locals/preview.mjs does, and run in the page.
    const raw = {
        name: 'raw',
        setup(b) {
            b.onResolve({ filter: /\?raw$/ }, (a) => ({
                path: resolve(a.resolveDir, a.path.slice(0, -4)),
                namespace: 'raw',
            }));
            b.onLoad({ filter: /.*/, namespace: 'raw' }, async (a) => ({
                contents: await readFile(a.path, 'utf8'),
                loader: 'text',
            }));
        },
    };
    const bundle = await build({
        entryPoints: [join(root, 'scripts/locals/rest-entry.ts')],
        bundle: true,
        write: false,
        format: 'iife',
        plugins: [raw],
    });
    await page.setContent('<body style="margin:0"></body>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    art = await page.evaluate((id) => window.restArt(id), character);
}
await page.setContent(
    factory
        ? `<body style="margin:0">${art.replace('<svg ', '<svg id="art" width="512" height="512" ')}</body>`
        : art.replace('<svg ', '<svg id="art" '),
);
// The Local's extent: every part but the tile and its shadow.
const { box, fill } = await page.evaluate((measureDrawn) => {
    const svg = document.getElementById('art');
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const part of svg.querySelectorAll(':scope > g[data-rig]')) {
        if (['tile', 'shadow'].includes(part.dataset.rig)) {
            continue;
        }
        // Posed parts carry transforms: the factory render measures where they are drawn (the svg is 512 px,
        // one unit a pixel); the rest of the icons measure the art as it is.
        const r = measureDrawn ? part.getBoundingClientRect() : part.getBBox();
        if (!r.width) {
            continue;
        }
        x0 = Math.min(x0, r.x);
        y0 = Math.min(y0, r.y);
        x1 = Math.max(x1, r.x + r.width);
        y1 = Math.max(y1, r.y + r.height);
    }
    const tile = svg.querySelector('[data-rig="tile"] rect');
    return { box: [x0, y0, x1, y1], fill: tile.getAttribute('fill') };
}, factory);
const tileFill = factory ? FACTORY_TILE : fill;
const round = (n) => +n.toFixed(2);
/** The Local filling `fit` of a square tile, its corners rounded or not. */
function icon(fit, rounded, withTile = true) {
    const [x0, y0, x1, y1] = box;
    const side = Math.max(x1 - x0, y1 - y0) / fit;
    const [x, y] = [(x0 + x1 - side) / 2, (y0 + y1 - side) / 2];
    const tile =
        `<rect x="${round(x)}" y="${round(y)}" width="${round(side)}" height="${round(side)}"` +
        `${rounded ? ` rx="${round(side * 0.18)}"` : ''} fill="${tileFill}"/>`;
    return art
        .replace(/viewBox="[^"]+"/, `viewBox="${round(x)} ${round(y)} ${round(side)} ${round(side)}"`)
        .replace(/<g data-rig="tile">.*?<\/g>/, withTile ? tile : '');
}

/** The Local alone, white: no tile, no shadow, every fill and stroke white (Android tints a notification icon). */
const silhouette = (fit) =>
    icon(fit, false, false)
        .replace(/<g data-rig="shadow"[^>]*>.*?<\/g>/s, '')
        .replace(
            /(<svg[^>]*>)/,
            '$1<style>[fill]:not([fill="none"]){fill:#fff!important}[stroke]{stroke:#fff!important}</style>',
        );

/** The Local on a clear background: the tile is left out, so only the Local is drawn. */
const clearTile = (fit) => icon(fit, false, false).replace(/<g data-rig="shadow"[^>]*>.*?<\/g>/s, '');

let icons;
let outDir;
if (factory) {
    outDir = join(root, 'apps/mobile/assets/factory');
    icons = [
        // Opaque and full-bleed, as the App Store requires; the Local framed as Apple's 180 is.
        ['icon-ios-1024.png', 1024, icon(0.72, false)],
        // The splash (on the scheme's screen color) and the launcher fallback: a rounded tile.
        ['icon-512.png', 512, icon(0.84, true)],
        // Android's adaptive foreground, clear around the Local, inside the circle that always shows (72 of the 108 dp the launcher masks to);
        // the background is `backgroundColor` in app.config.ts.
        ['icon-adaptive-foreground-512.png', 512, clearTile(0.52)],
        ['notification-icon.png', 96, silhouette(0.92)],
    ];
} else {
    const favicon = icon(0.84, true);
    writeFileSync(join(root, 'public/favicon.svg'), favicon);
    icons = [
        ['icon-192.png', 192, favicon],
        ['icon-512.png', 512, favicon],
        // Android crops a maskable icon to as little as the middle 80% circle.
        ['icon-maskable-512.png', 512, icon(0.62, false)],
        // iOS only rounds the corners.
        ['apple-touch-icon.png', 180, icon(0.72, false)],
        // The native app's iOS icon, framed as Apple's 180 is. Its tile fills it, so it has no alpha.
        ['../../apps/mobile/assets/icon-ios-1024.png', 1024, icon(0.72, false)],
    ];
    outDir = join(root, 'public/icons');
}
for (const [name, size, source] of icons) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
        `<body style="margin:0">${source.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body>`,
    );
    await page.locator('svg').screenshot({
        path: join(outDir, name),
        omitBackground: true,
    });
}
await browser.close();
console.log(`${character}: ${factory ? 'factory icons' : 'public/favicon.svg and icons'} ${icons.length} written`);
