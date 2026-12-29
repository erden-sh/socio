import { afterEach, expect, it } from 'vitest';

import type { ApprovalsState } from '@socio/shared/approvals';

import { approvalsView, type ApprovalsViewSources } from '../src/server/approvals/views.js';

import { closeHomeApps, homeApp, json } from './helpers/home-app.js';

afterEach(closeHomeApps);

// `GET /api/approvals` (socio-196): what waits is asked for by status.
it('lists a pending approval however many newer ones were decided', async () => {
    const decided = Array.from({ length: 120 }, (_, index) => ({ id: `done-${index}`, status: 'approved' }));
    const all = [...decided, { id: 'waiting', status: 'pending' }];
    const sources = {
        approvals: {
            list: async (_user: string, { status, limit }: { status?: string; limit: number }) =>
                all.filter((item) => !status || item.status === status).slice(0, limit),
            capabilities: () => [],
            policies: async () => [],
            auditFor: async () => [],
            guidance: async () => [],
        },
        flags: { enabled: () => false },
    } as unknown as ApprovalsViewSources;

    const view = await approvalsView(sources, 'alice');
    expect(view.pending.map((item) => item.id)).toEqual(['waiting']);
    expect(view.recent).toHaveLength(50);
    expect(view.recent.every((item) => item.status !== 'pending')).toBe(true);
});

it('lists every pending approval, past any page size', async () => {
    const { db, as } = await homeApp();
    const alice = await as('alice');
    const add = db.prepare(
        "INSERT INTO approval_requests(id, userId, dotId, capability, summary, payload, status, createdAt, expiresAt) VALUES (?, 'alice', 'sebas', 'fixture', 'Do it', '{}', 'pending', ?, ?)",
    );
    const now = Date.now();
    for (let index = 0; index < 501; index += 1) {
        add.run(`waiting-${index}`, now - index, now + 3_600_000);
    }
    const { pending } = await json<ApprovalsState>(alice('/approvals'));
    expect(pending).toHaveLength(501);
    expect(pending.at(-1)!.id).toBe('waiting-500');
});
