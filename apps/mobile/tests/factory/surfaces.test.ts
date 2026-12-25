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
const GROUPED = ['inbox-screen', 'projects-screen', 'projects-pages', 'capacity-screen', 'capacity-pages'];
// Its bg-plain frames: Sessions (S1), a chat (S2), the live session.
const PLAIN = ['sessions-screen', 'chat-screen', 'live-session-screen'];

describe("the Factory app's surfaces", () => {
    it('draws every card through FactoryCard, TapRow or TapCard, never bg-card with a border', () => {
        const files = readdirSync(dir).filter((name) => name.endsWith('.tsx'));
        // (The reply box keeps bg-card with its input's border: a field, not a card.)
        const handDrawn = /\bborder-border\b[^"'`]*\bbg-card\b|\bbg-card\b[^"'`]*\bborder-border\b/;
        for (const name of files) {
            expect(readFileSync(join(dir, name), 'utf8'), name).not.toMatch(handDrawn);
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
        expect(phone.match(/useCardSurface\(\)/g)?.length, 'FactoryCard, TapRow and TapCard').toBe(3);
        expect(phone).not.toMatch(/border-border/);
        expect(source('sheet-parts')).toMatch(/<GroupedPage>/);
    });
});
