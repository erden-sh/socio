import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

// The Factory app's surfaces, as the board draws them in Light and Dark (L1–L4): grouped pages (the
// system's grouped background, cards on its cell color) and plain ones (cards on the secondary
// background), never a card drawn by hand with Socio's card color and a border.

const dir = join(__dirname, '../../src/factory');
const source = (name: string) => readFileSync(join(dir, `${name}.tsx`), 'utf8');
const screens = (name: string) => source(name).match(/<Screen\b[^>]*>/g) ?? [];

// The board's bg-grouped frames: Inbox (I1, X1), Projects (P1–P4), Capacity (C1–C3).
const GROUPED = [
    'inbox-screen',
    'projects-screen',
    'projects-pages',
    'backlog-pages',
    'capacity-screen',
    'capacity-pages',
];
// Its bg-plain frames: Sessions (S1), a chat (S2), the live session.
const PLAIN = ['sessions-screen', 'chat-screen', 'live-session-screen'];

describe("the Factory app's surfaces", () => {
    it('draws every card through FactoryCard, TapRow or TapCard, never with a border of its own', () => {
        const files = readdirSync(dir).filter((name) => name.endsWith('.tsx'));
        // A card's edge, where it has one, is the surface's hairline (useCardSurface); a hand-drawn
        // border-border card (bg-card, or a muted fill as a task chat's tool line had) keeps Dark's look
        // in Light. (The reply box keeps its input's border: a field, not a card.)
        for (const name of files) {
            const text = readFileSync(join(dir, name), 'utf8');
            expect(text, name).not.toMatch(/\bborder-border\b/);
            expect(text, name).not.toMatch(/\bbg-card\b[^"'`]*\bp-4\b/);
        }
    });

    it('puts the board’s grouped screens on a grouped page, and the plain ones on a plain page', () => {
        for (const name of GROUPED) {
            expect(screens(name).length, name).toBeGreaterThan(0);
            for (const tag of screens(name)) {
                expect(tag, name).toMatch(/\bgrouped\b/);
            }
        }
        for (const name of PLAIN) {
            expect(screens(name).length, name).toBeGreaterThan(0);
            for (const tag of screens(name)) {
                expect(tag, name).not.toMatch(/\bgrouped\b/);
            }
        }
    });

    it("draws a card on the grouped page's cell, else the plain page's surface, and a sheet as a grouped page", () => {
        const phone = source('phone-ui');
        expect(phone.match(/useCardSurface\(\)/g)?.length, 'FactoryCard, FactoryGroup, TapRow and TapCard').toBe(4);
        expect(phone).not.toMatch(/border-border/);
        expect(source('sheet-parts')).toMatch(/<GroupedPage>/);
    });

    it("tints a session's request card amber, as the board does (L3, S2; factory-328)", () => {
        const panel = source('session-ask-panel');
        // Amber at 12 % over the page is the board's #fff3e0 on white; the ring is amber at a quarter.
        expect(panel).toMatch(/border border-tone-amber\/25 bg-tone-amber-tint/);
        expect(panel).not.toMatch(/paused-banner/);
    });
});
