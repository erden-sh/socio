import { expect, it } from 'vitest';

import { approvalsView, type ApprovalsViewSources } from '../src/server/approvals/views.js';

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
