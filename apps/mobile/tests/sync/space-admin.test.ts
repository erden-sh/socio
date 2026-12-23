import { describe, expect, it, vi } from 'vitest';

import type { SpacePeopleView } from '@socio/shared/space-memory';

import {
    decideProposal,
    lostSpace,
    personPath,
    proposalPath,
    removeFromSpace,
    renameSpace,
    setSpaceRole,
    type SpaceAdminContext,
} from '../../src/sync/space-admin';

// A Space editor's actions against a fake fetch: each request once, online
// only, never queued; the memory read again after a decision, the people's
// answer put in the held copy, the shell pulled for a name or people change,
// and the lost-Space path (shell and section again) for a 404 that says the
// Space isn't there or a 403. Refusals carry status and code, never text.

const PEOPLE: SpacePeopleView = {
    spaceId: 'ops',
    membersOnly: true,
    people: [
        { userId: 'u-ada', name: 'Ada', role: 'editor', addedBy: null, addedAt: 1 },
        { userId: 'u-bob', name: 'Bob', role: 'member', addedBy: 'u-ada', addedAt: 2 },
    ],
    access: 'editor',
    candidates: [],
};

interface Sent {
    readonly path: string;
    readonly method: string;
    readonly json: unknown;
}

function setup(answer: (sent: Sent) => Response | Promise<Response> = () => json({ ok: true })) {
    const sent: Sent[] = [];
    const refreshed: string[] = [];
    const put = vi.fn(async () => {});
    const refreshShell = vi.fn();
    const onError = vi.fn();
    const drops = { count: 0 };
    const context = (connected: boolean | null = true): SpaceAdminContext => ({
        fetch: (async (path: string, init: { method?: string; json?: unknown } = {}) => {
            const one = { path, method: init.method ?? 'GET', json: init.json };
            sent.push(one);
            return answer(one);
        }) as unknown as SpaceAdminContext['fetch'],
        connected,
        sections: {
            item: (key: string) =>
                ({
                    key,
                    refresh: async () => {
                        refreshed.push(key);
                        return { outcome: 'fresh' } as const;
                    },
                }) as never,
            put,
        },
        refreshShell,
        generation: () => drops.count,
        onError,
    });
    return { sent, refreshed, put, refreshShell, onError, context, drops };
}

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('a proposal’s Approve and Reject', () => {
    it('posts the web’s request, then reads the memory again', async () => {
        const s = setup();
        await expect(decideProposal(s.context(), 'ops', 'v 1', 'approve')).resolves.toEqual({ outcome: 'done' });
        await expect(decideProposal(s.context(), 'ops', 'v2', 'reject')).resolves.toEqual({ outcome: 'done' });
        expect(s.sent).toEqual([
            { path: '/api/spaces/ops/memory/proposals/v%201/approve', method: 'POST', json: {} },
            { path: '/api/spaces/ops/memory/proposals/v2/reject', method: 'POST', json: {} },
        ]);
        expect(s.refreshed).toEqual(['ops/memory', 'ops/memory']);
        expect(s.refreshShell).not.toHaveBeenCalled();
    });

    it('sends nothing offline', async () => {
        const s = setup();
        await expect(decideProposal(s.context(false), 'ops', 'v1', 'approve')).resolves.toEqual({
            outcome: 'offline',
        });
        expect(s.sent).toEqual([]);
        expect(s.refreshed).toEqual([]);
    });

    it('carries a refusal’s status and code, and reads the memory again', async () => {
        const s = setup(() =>
            json({ error: 'That proposal is no longer waiting.', code: 'memory.proposal_not_waiting' }, 409),
        );
        const result = await decideProposal(s.context(), 'ops', 'v1', 'approve');
        expect(result).toEqual({ outcome: 'refused', status: 409, code: 'memory.proposal_not_waiting' });
        expect(lostSpace(result)).toBe(false);
        expect(s.refreshed).toEqual(['ops/memory']);
        expect(s.refreshShell).not.toHaveBeenCalled();
    });

    it('goes the lost-Space way on the Space’s 404 and on a 403', async () => {
        for (const [status, code] of [
            [404, 'spaces.not_found'],
            [404, null],
            [403, 'spaces.editors_only'],
        ] as const) {
            const s = setup(() => json(code === null ? {} : { error: 'x', code }, status));
            const result = await decideProposal(s.context(), 'ops', 'v1', 'reject');
            expect(lostSpace(result), `${status} ${code}`).toBe(true);
            expect(s.refreshShell).toHaveBeenCalledOnce();
            expect(s.refreshed).toEqual(['ops/memory']);
        }
        // A proposal gone is not the Space gone.
        const s = setup(() => json({ error: 'x', code: 'memory.entry_not_found' }, 404));
        expect(lostSpace(await decideProposal(s.context(), 'ops', 'v1', 'reject'))).toBe(false);
        expect(s.refreshShell).not.toHaveBeenCalled();
    });

    it('says no answer for a 5xx or a request that broke off, and never sends again', async () => {
        const failing = setup(() => json({}, 502));
        await expect(decideProposal(failing.context(), 'ops', 'v1', 'approve')).resolves.toEqual({
            outcome: 'no-answer',
        });
        const broken = setup(() => {
            throw new TypeError('Network request failed');
        });
        await expect(decideProposal(broken.context(), 'ops', 'v1', 'approve')).resolves.toEqual({
            outcome: 'no-answer',
        });
        expect(broken.sent).toHaveLength(1);
        expect(broken.refreshed).toEqual(['ops/memory']);
    });
});

describe('a rename', () => {
    it('patches the trimmed name and pulls the shell for it', async () => {
        const s = setup(() => json({ id: 'ops', name: 'Studio' }));
        await expect(renameSpace(s.context(), 'ops', '  Studio ')).resolves.toEqual({ outcome: 'done' });
        expect(s.sent).toEqual([{ path: '/api/spaces/ops', method: 'PATCH', json: { name: 'Studio' } }]);
        expect(s.refreshShell).toHaveBeenCalledOnce();
    });

    it('is refused with the name rule’s code, nothing else read', async () => {
        const s = setup(() => json({ error: 'x', code: 'spaces.name_invalid' }, 400));
        await expect(renameSpace(s.context(), 'ops', 'x')).resolves.toEqual({
            outcome: 'refused',
            status: 400,
            code: 'spaces.name_invalid',
        });
        expect(s.refreshShell).not.toHaveBeenCalled();
        expect(s.refreshed).toEqual([]);
    });
});

describe('the people', () => {
    it('adds or changes a role and puts the people the server answers', async () => {
        const s = setup(() => json(PEOPLE));
        await expect(setSpaceRole(s.context(), 'ops', 'u-bob', 'member')).resolves.toEqual({ outcome: 'done' });
        expect(s.sent).toEqual([{ path: '/api/spaces/ops/people/u-bob', method: 'PUT', json: { role: 'member' } }]);
        expect(s.put).toHaveBeenCalledWith('ops/people', { section: 'people', people: PEOPLE });
        expect(s.refreshShell).toHaveBeenCalledOnce();
    });

    it('removes a person: the people again, or `left` when the person no longer reads the Space', async () => {
        const s = setup(() => json(PEOPLE));
        await expect(removeFromSpace(s.context(), 'ops', 'u bob')).resolves.toEqual({ outcome: 'done' });
        expect(s.sent[0]).toEqual({ path: '/api/spaces/ops/people/u%20bob', method: 'DELETE', json: undefined });
        expect(s.put).toHaveBeenCalledOnce();

        const self = setup(() => json({ ok: true }));
        await expect(removeFromSpace(self.context(), 'ops', 'u-ada')).resolves.toEqual({ outcome: 'left' });
        expect(self.put).not.toHaveBeenCalled();
        expect(self.refreshShell).toHaveBeenCalledOnce();
    });

    it('reads the people again when the answer isn’t one it can read', async () => {
        const s = setup(() => json({ people: 'nope' }));
        await expect(setSpaceRole(s.context(), 'ops', 'u-bob', 'editor')).resolves.toEqual({ outcome: 'done' });
        expect(s.put).not.toHaveBeenCalled();
        expect(s.onError).toHaveBeenCalledOnce();
        expect(s.refreshed).toEqual(['ops/people']);
    });

    it('reads the people again after a refusal, the shell too for a 403', async () => {
        const gone = setup(() => json({ error: 'x', code: 'spaces.person_not_in_space' }, 404));
        await expect(removeFromSpace(gone.context(), 'ops', 'u-bob')).resolves.toMatchObject({
            outcome: 'refused',
            code: 'spaces.person_not_in_space',
        });
        expect(gone.refreshed).toEqual(['ops/people']);
        expect(gone.refreshShell).not.toHaveBeenCalled();

        const former = setup(() => json({ error: 'x', code: 'spaces.editors_only' }, 403));
        await setSpaceRole(former.context(), 'ops', 'u-bob', 'editor');
        expect(former.refreshShell).toHaveBeenCalledOnce();
        expect(former.refreshed).toEqual(['ops/people']);
    });

    it('stores nothing from an answer that comes after the Space was dropped, for a role or a removal', async () => {
        for (const send of [
            (c: SpaceAdminContext) => setSpaceRole(c, 'ops', 'u-bob', 'editor'),
            (c: SpaceAdminContext) => removeFromSpace(c, 'ops', 'u-bob'),
        ]) {
            let release = () => {};
            const held = new Promise<void>((resolve) => {
                release = resolve;
            });
            const s = setup(async () => {
                await held;
                return json(PEOPLE);
            });
            const going = send(s.context());
            // The person loses the Space while the request is out: the shell's pull drops it.
            s.drops.count += 1;
            release();
            await expect(going).resolves.toEqual({ outcome: 'done' });
            expect(s.put).not.toHaveBeenCalled();
            expect(s.refreshed).toEqual([]);
        }
    });

    it('reads nothing again after a refusal that came once the Space was dropped', async () => {
        let release = () => {};
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        const s = setup(async () => {
            await held;
            return json({ error: 'x', code: 'spaces.not_found' }, 404);
        });
        const going = decideProposal(s.context(), 'ops', 'v1', 'approve');
        s.drops.count += 1;
        release();
        await going;
        expect(s.refreshed).toEqual([]);
        expect(s.refreshShell).toHaveBeenCalledOnce();
    });

    it('names its paths with the ids encoded', () => {
        expect(personPath('a/b', 'c d')).toBe('/api/spaces/a%2Fb/people/c%20d');
        expect(proposalPath('ops', 'p?1', 'reject')).toBe('/api/spaces/ops/memory/proposals/p%3F1/reject');
    });
});
