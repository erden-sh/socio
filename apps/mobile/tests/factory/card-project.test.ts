import { describe, expect, it } from 'vitest';

import { projectWord, sessionProject, withProject } from '../../src/factory/card-project';
import { createFixtureBroker } from '../../src/factory/dev/fixture-broker';
import { type BacklogAnswer, loadBacklog } from '../../src/net/factory/backlog';
import { type FactorySession, readSessions } from '../../src/net/factory/sessions';
import { readWaiting } from '../../src/net/factory/waiting';

// An Inbox session card's header (board I1, "Factory Mobile · Factory"): the session, then its project, the
// backlog's for the item it holds, else the push's own, else none.

describe("a session card's project, over the fixture broker", () => {
    const fixture = createFixtureBroker();
    const read = async (path: string) => {
        const response = await fixture.fetch(`${fixture.origin}${path}`, { method: 'GET', headers: {} });
        return response.json() as Promise<unknown>;
    };

    it('is the backlog project of the held item, else the push project, else none', async () => {
        const waiting = readWaiting(await read('/api/waiting'));
        const sessions = readSessions(await read('/api/sessions')).sessions;
        const backlog = await loadBacklog(fixture);
        const header = (session: string) => {
            const card = waiting.sessionApprovals.find((ask) => ask.session === session)!;
            return withProject(card.name, sessionProject(card, sessions, backlog));
        };
        // factory-app holds factory-231, in the backlog's Factory: that wins over its push project, socio.
        expect(header('s-1')).toBe('factory-app · Factory');
        // registry-cleanup holds nothing: its push project, capitalized as the backlog writes projects.
        expect(header('s-3')).toBe('registry-cleanup · Erden');
        // docs-search has neither: just its name.
        expect(header('s-4')).toBe('docs-search');
    });
});

describe('sessionProject', () => {
    const live = (over: Partial<FactorySession>): FactorySession =>
        ({ id: 's-9', name: 'Factory Mobile', project: null, ...over }) as FactorySession;
    const backlog = (holder: string, stream = 'factory'): BacklogAnswer =>
        ({
            available: true,
            streams: [{ id: 'factory', name: 'Factory' }],
            items: [{ id: 'factory-1', stream, holder }],
            unreadable: 0,
            cut: false,
        }) as never;
    const card = { session: 's-9', name: 'Interactive session' };

    it("matches the holder by the push session's name, not the card's", () => {
        expect(sessionProject(card, [live({})], backlog('Factory Mobile'))).toBe('Factory');
        expect(sessionProject(card, [live({})], backlog('Interactive session'))).toBeNull();
    });

    it("falls back to the card's name when the push doesn't list the session", () => {
        expect(sessionProject(card, null, backlog('Interactive session'))).toBe('Factory');
        expect(sessionProject(card, [], backlog('Interactive session'))).toBe('Factory');
    });

    it('uses the push project when the backlog is refused, missing, still loading, or names no stream', () => {
        const pushed = [live({ project: { id: 'p', name: 'socio', letter: 'S' } })];
        expect(sessionProject(card, pushed, { available: false, why: 'refused' })).toBe('Socio');
        expect(sessionProject(card, pushed, null)).toBe('Socio');
        expect(sessionProject(card, pushed, backlog('Factory Mobile', 'gone'))).toBe('Socio');
        expect(sessionProject(card, [live({})], { available: false, why: 'missing' })).toBeNull();
    });
});

describe('projectWord and withProject', () => {
    it('capitalize only the first letter, and leave a header alone with no project', () => {
        expect(projectWord('socio')).toBe('Socio');
        expect(projectWord('socio-plugins')).toBe('Socio-plugins');
        expect(projectWord('Erden')).toBe('Erden');
        expect(projectWord(' ñandú ')).toBe('Ñandú');
        expect(withProject('Gates', 'Factory')).toBe('Gates · Factory');
        expect(withProject('docs-search', null)).toBe('docs-search');
    });
});
