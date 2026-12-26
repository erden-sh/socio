import { describe, expect, it } from 'vitest';

import { projectWord, sessionProject, taskHeader, taskProject, withProject } from '../../src/factory/card-project';
import { createFixtureBroker } from '../../src/factory/dev/fixture-broker';
import { type BacklogAnswer, loadBacklog } from '../../src/net/factory/backlog';
import { type FactorySession, readSessions } from '../../src/net/factory/sessions';
import { readWaiting } from '../../src/net/factory/waiting';
import { readWork, type WorkTask } from '../../src/net/factory/work';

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

describe("a broker task card's header, over the fixture broker", () => {
    const fixture = createFixtureBroker();
    const read = async (path: string) => {
        const response = await fixture.fetch(`${fixture.origin}${path}`, { method: 'GET', headers: {} });
        return response.json() as Promise<unknown>;
    };

    it("is the task's goal and its item's project, else the label alone", async () => {
        const waiting = readWaiting(await read('/api/waiting'));
        const tasks = readWork(await read('/api/work')).tasks;
        const backlog = await loadBacklog(fixture);
        const header = (task: string) => {
            const card = waiting.items.find((item) => item.task === task)!;
            const { who, project } = taskHeader(card, tasks, backlog);
            return withProject(who, project);
        };
        // t-ada-1 works on factory-235, in the backlog's Factory; t-bob-2 on socio-78, in Socio.
        expect(header('t-ada-1')).toBe('Ship the sign-in screen · Factory');
        expect(header('t-bob-2')).toBe('Move images to arm64 · Socio');
        // t-alice-3 names no item: its label, as before.
        expect(header('t-alice-3')).toBe('Alice · Registry');
    });
});

describe('taskProject and taskHeader', () => {
    const work = (item: string | null) => [{ id: 't-1', item } as WorkTask];
    const backlog: BacklogAnswer = {
        available: true,
        streams: [{ id: 'factory', name: 'factory' }],
        items: [{ id: 'factory-1', stream: 'factory', holder: null }],
        unreadable: 0,
        cut: false,
    } as never;
    const card = { task: 't-1', goal: 'Rulo icon', label: 'Ada · Web' };

    it("needs the task's item, a backlog that shows, and the item's project", () => {
        expect(taskProject('t-1', work('factory-1'), backlog)).toBe('Factory');
        expect(taskProject('t-1', work(null), backlog)).toBeNull();
        expect(taskProject('t-1', work('factory-9'), backlog)).toBeNull();
        expect(taskProject('t-2', work('factory-1'), backlog)).toBeNull();
        expect(taskProject('t-1', null, backlog)).toBeNull();
        expect(taskProject('t-1', work('factory-1'), { available: false, why: 'refused' })).toBeNull();
        expect(taskProject('t-1', work('factory-1'), null)).toBeNull();
    });

    it('keeps the label, with no project, unless both a project and a goal are there', () => {
        expect(taskHeader(card, work('factory-1'), backlog)).toEqual({ who: 'Rulo icon', project: 'Factory' });
        expect(taskHeader(card, work(null), backlog)).toEqual({ who: 'Ada · Web', project: null });
        expect(taskHeader({ ...card, goal: '  ' }, work('factory-1'), backlog)).toEqual({
            who: 'Ada · Web',
            project: 'Factory',
        });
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
