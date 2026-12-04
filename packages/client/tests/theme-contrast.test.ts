import { readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

import { color, contrast, light, palette, themes } from './helpers/theme-tokens';

// The theme's tokens meet WCAG AA where text sits on them,
// in light and in dark: white (or the dark theme's ink) on the primary
// fill at rest, hovered and disabled; the sidebar's quieter words on its
// rows; muted words on the surfaces they're used on; the menus' focus
// ring against the menu; a pending message's words on its tint; the own
// bubble's words; a chat's links on what they sit on.

const transcript = readFileSync(new URL('../src/modules/chat/ChatTranscript.tsx', import.meta.url), 'utf8');

it.each(Object.entries(themes))(
    'keeps the primary fill’s words at 4.5:1 at rest, hovered and disabled (%s)',
    (_, theme) => {
        const ink = color(theme, 'primary-foreground');
        for (const fill of ['primary', 'primary-hover', 'primary-disabled']) {
            expect(contrast(ink, color(theme, fill)), fill).toBeGreaterThanOrEqual(4.5);
        }
        expect(
            contrast(color(theme, 'sidebar-primary-foreground'), color(theme, 'sidebar-primary')),
        ).toBeGreaterThanOrEqual(4.5);
    },
);

it('puts white on the primary fill in light, darker than the brand it comes from', () => {
    expect(color(light, 'primary-foreground').toLowerCase()).toBe('#ffffff');
    // The brand itself is under 4.5:1 with white: an accent, not a fill.
    expect(contrast('#ffffff', color(light, 'brand'))).toBeLessThan(4.5);
    expect(contrast('#ffffff', color(light, 'primary'))).toBeGreaterThanOrEqual(5);
});

it.each(Object.entries(themes))('keeps quieter words at 4.5:1 on the surfaces they sit on (%s)', (_, theme) => {
    for (const surface of ['sidebar', 'sidebar-accent']) {
        expect(
            contrast(color(theme, 'sidebar-muted-foreground'), color(theme, surface)),
            surface,
        ).toBeGreaterThanOrEqual(4.5);
    }
    for (const surface of ['background', 'card', 'popover', 'muted', 'accent']) {
        expect(contrast(color(theme, 'muted-foreground'), color(theme, surface)), surface).toBeGreaterThanOrEqual(4.5);
    }
});

it.each(Object.entries(themes))(
    'rings a menu’s keyboard item at 3:1 or more against the menu and the item (%s)',
    (_, theme) => {
        for (const surface of ['popover', 'accent']) {
            expect(contrast(color(theme, 'ring'), color(theme, surface)), surface).toBeGreaterThanOrEqual(3);
        }
    },
);

it('shows a pending message’s words at 4.5:1 on its tint, its own and its links', () => {
    const pending = transcript.match(/const pending = \{([\s\S]*?)\n\};/)![1]!;
    // Its tint and its links are tokens, and its words the theme's own.
    expect(pending).toContain('bg-user-bubble-pending ');
    expect(pending).toContain('[:where(&)_a]:text-chat-link');
    expect(pending).toContain('text-foreground');
    expect(pending).not.toMatch(/opacity/);
    for (const [name, theme] of Object.entries(themes)) {
        const tint = color(theme, 'user-bubble-pending');
        expect(contrast(color(theme, 'foreground'), tint), name).toBeGreaterThanOrEqual(4.5);
        expect(contrast(color(theme, 'chat-link'), tint), name).toBeGreaterThanOrEqual(4.5);
    }
    // The sending bubble's pending look is the same tint.
    expect(transcript).toContain('in-data-delivery:bg-user-bubble-pending ');
    expect(transcript).toContain('in-data-delivery:[:where(&)_a]:text-chat-link');
});

it.each(Object.entries(themes))('keeps the own bubble’s words and links at 4.5:1 on it (%s)', (_, theme) => {
    expect(contrast(color(theme, 'user-bubble-foreground'), color(theme, 'user-bubble'))).toBeGreaterThanOrEqual(4.5);
});

it.each(Object.entries(themes))(
    'keeps a chat’s links at 4.5:1 on a reply’s page and another person’s bubble (%s)',
    (_, theme) => {
        for (const surface of ['background', 'muted']) {
            expect(contrast(color(theme, 'chat-link'), color(theme, surface)), surface).toBeGreaterThanOrEqual(4.5);
        }
    },
);

const workspacePalettes = ['indigo', 'erden', 'erden-glass', 'cobalt', 'plum', 'clay'] as const;

it.each(workspacePalettes)('ships both schemes of %s with usable text, controls and focus', (id) => {
    for (const scheme of ['light', 'dark'] as const) {
        const selector = `:root[data-theme=${id}]${scheme === 'dark' ? '.dark' : ''}`;
        const tokens = { ...themes[scheme], ...palette(selector) };
        for (const [ink, surface, ratio] of [
            ['foreground', 'background', 4.5],
            ['card-foreground', 'card', 4.5],
            ['popover-foreground', 'popover', 4.5],
            ['primary-foreground', 'primary', 4.5],
            ['primary-foreground', 'primary-hover', 4.5],
            ['primary-foreground', 'primary-disabled', 4.5],
            ['sidebar-muted-foreground', 'sidebar-accent', 4.5],
            ['muted-foreground', 'muted', 4.5],
            ['ring', 'popover', 3],
            ['ring', 'accent', 3],
            ['input', 'card', 3],
            ['destructive-foreground', 'destructive', 4.5],
            ['destructive', 'card', 4.5],
            ['chat-link', 'muted', 4.5],
            ['chat-link', 'user-bubble-pending', 4.5],
        ] as const) {
            expect(
                contrast(color(tokens, ink), color(tokens, surface)),
                `${scheme} ${ink} on ${surface}`,
            ).toBeGreaterThanOrEqual(ratio);
        }
    }
});

// Data blocks (CB-452): the series colors and the comparison's outline stand out from the
// cards at 3:1 (marks), and each status ink reads at 4.5:1 on its own tint
// and on the cards, in every palette, light and dark. Both sets are Socio's
// own, after Erden UI's, so they are read from globals.css.
const globals = readFileSync(new URL('../src/globals.css', import.meta.url), 'utf8');
const socioTokens = (dark: boolean) => {
    const selector = dark ? ':root.dark,\n:root[data-theme].dark {' : ':root,\n:root[data-theme] {';
    const tokens: Record<string, string> = {};
    let at = globals.indexOf(selector);
    while (at >= 0) {
        const body = globals.slice(at + selector.length, globals.indexOf('}', at));
        for (const [, name, value] of body.matchAll(/--([\w-]+):\s*([^;]+)/g)) {
            tokens[name!] = value!.trim();
        }
        at = globals.indexOf(selector, at + 1);
    }
    return tokens;
};

it.each(['socio', ...workspacePalettes])('keeps chart and status colors readable on the cards of %s', (id) => {
    for (const scheme of ['light', 'dark'] as const) {
        const own =
            id === 'socio'
                ? themes[scheme]
                : { ...themes[scheme], ...palette(`:root[data-theme=${id}]${scheme === 'dark' ? '.dark' : ''}`) };
        const tokens = { ...own, ...socioTokens(scheme === 'dark') };
        const card = color(tokens, 'card');
        for (const series of ['chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5']) {
            expect(contrast(color(tokens, series), card), `${scheme} ${series}`).toBeGreaterThanOrEqual(3);
        }
        for (const status of ['passed', 'warning', 'failed', 'info']) {
            const ink = color(tokens, `status-${status}`);
            expect(
                contrast(ink, color(tokens, `status-${status}-tint`)),
                `${scheme} ${status} tint`,
            ).toBeGreaterThanOrEqual(4.5);
            expect(contrast(ink, card), `${scheme} ${status} on card`).toBeGreaterThanOrEqual(4.5);
        }
    }
});
