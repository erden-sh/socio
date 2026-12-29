/** What a waiting request would change is worked out as its person reads it, and never kept or told. */
import { expect, it } from 'vitest';

import type { ApprovalAffects } from '@socio/shared/approvals';

import { approvalNotice } from '../src/server/approvals/notices.js';
import { sqliteApprovals } from '../src/server/approvals/services.js';

import { WorkspaceStore } from './helpers/stores.js';
import { testDatabase } from './helpers/test-database.js';

it('is worked out at each read, only while the request waits', async () => {
    const workspace = new WorkspaceStore(testDatabase());
    workspace.recordUser({ id: 'alice', name: 'Alice', role: 'member' });
    const dot = workspace.dots()[0]!;
    const approvals = sqliteApprovals(workspace.db, { dotName: (id) => workspace.dot(id)?.name });
    let titles: string[] | null = ['Sales'];
    let looks = 0;
    approvals.register<{ note: string }>({
        capability: 'test.change',
        label: 'Change it',
        description: 'A change.',
        manualOnly: true,
        auto: { allowed: false },
        execute: () => 'Changed.',
        affects: async ({ userId, payload }): Promise<ApprovalAffects> => {
            looks++;
            expect([userId, payload]).toEqual(['alice', { note: 'n' }]);
            if (!titles) {
                throw new Error('busy');
            }
            return { link: '/data/datasets/d1', dashboards: titles, more: 0 };
        },
    });
    const asked = await approvals.request({
        userId: 'alice',
        dotId: dot.id,
        capability: 'test.change',
        summary: 'Change it',
        details: ['A detail.'],
        payload: { note: 'n' },
    });
    const { id } = asked as { id: string };
    expect(await approvals.get(id, 'alice', { onCard: true })).toMatchObject({ affects: { dashboards: ['Sales'] } });
    // Worked out where a card shows it: read for anything else, it only says there is one.
    expect((await approvals.list('alice', { onCard: true }))[0]!.affects).toMatchObject({ dashboards: ['Sales'] });
    titles = null;
    expect((await approvals.list('alice', { status: 'pending' }))[0]!.affects).toBeNull();
    expect((await approvals.get(id, 'alice')).affects).toBeNull();
    expect(looks).toBe(2);
    titles = ['Rates'];
    const view = await approvals.get(id, 'alice', { onCard: true });
    expect(view.affects).toEqual({ link: '/data/datasets/d1', dashboards: ['Rates'], more: 0 });
    // A message can't show it: decided in Socio only, also when it can't be worked out.
    expect(approvalNotice(view)).toContain('Decide on its card in Socio');
    titles = null;
    const unknown = await approvals.get(id, 'alice', { onCard: true });
    expect(unknown.affects).toBeNull();
    expect(approvalNotice(unknown)).toContain('Decide on its card in Socio');
    await expect(approvals.decide(id, 'alice', true, 'message')).rejects.toThrow('Decide on its card');

    titles = ['Sales'];
    expect(await approvals.decide(id, 'alice', true)).not.toHaveProperty('affects');
    const stored = workspace.db.prepare('SELECT * FROM approval_requests').all();
    expect(JSON.stringify([asked, stored])).not.toMatch(/Sales|Rates/);
});
