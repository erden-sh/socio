import { describe, expect, it } from 'vitest';

import type { IssueDetail } from '@socio/shared/issues/issue-types';

import type { AuthedFetch, AuthedRequestInit } from '../../src/net/authed-fetch';
import { NetworkError } from '../../src/net/errors';
import {
    decideTriage,
    deleteIssue,
    deleteIssueFile,
    forgetIssue,
    type IssueAdminContext,
} from '../../src/sync/issue-admin';
import { ISSUES } from '../../src/sync/issues';
import type { ConfirmedChange } from '../../src/sync/snapshot-cache';

// An admin's actions on an issue, online only and never queued, against a
// fake fetch that answers as src/server/issues/routes.ts does, a fake cache
// and fake held details.

const T = Date.UTC(2026, 10, 8, 14, 45);

const json = (status: number, body: unknown = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function detail(fields: Partial<IssueDetail['issue']> = {}, attachments: string[] = ['a1', 'a2']): IssueDetail {
    return {
        issue: {
            id: 'i12',
            number: 12,
            title: 'Search misses accents',
            body: '',
            status: 'triage',
            priority: 'medium',
            kind: 'bug',
            area: null,
            labels: [],
            reporterId: 'u-ben',
            assigneeId: null,
            resolution: null,
            source: 'web',
            createdAt: T,
            updatedAt: T,
            closedAt: null,
            ...fields,
        },
        comments: [],
        attachments: attachments.map((id) => ({
            id,
            issueId: 'i12',
            commentId: null,
            name: `${id}.png`,
            mediaType: 'image/png' as const,
            size: 1,
            sha256: id,
            uploaderId: 'u-ben',
            createdAt: T,
        })),
        events: [],
        users: {},
    };
}

function setup(
    answer: (method: string, path: string) => Response | 'drop',
    options: { connected?: boolean | null } = {},
) {
    const log: string[] = [];
    const confirmed: ConfirmedChange[] = [];
    const puts: [string, IssueDetail][] = [];
    const refreshed: string[] = [];
    let held: IssueDetail | null = detail();
    const fetch: AuthedFetch = async (input: string, init: AuthedRequestInit = {}) => {
        const method = init.method ?? 'GET';
        log.push(`${method} ${input}`);
        const result = answer(method, input);
        if (result === 'drop') {
            throw new NetworkError(input);
        }
        return result;
    };
    const context: IssueAdminContext = {
        fetch,
        connected: options.connected === undefined ? true : options.connected,
        cache: {
            confirm: async (change) => {
                confirmed.push(change);
            },
        },
        details: {
            put: async (key, item) => {
                puts.push([key, item]);
                held = item;
            },
            peek: () => (held === null ? undefined : ({ state: { value: held } } as never)),
            refreshKnown: async (key) => {
                refreshed.push(key);
                return null;
            },
        },
    };
    return {
        context,
        log,
        confirmed,
        puts,
        refreshed,
        forget: () => {
            held = null;
        },
    };
}

describe('the triage proposal', () => {
    it('applies it and holds the answer’s detail, whose fields show at once', async () => {
        const applied = detail({ priority: 'high', updatedAt: T + 5 });
        const server = setup(() => json(200, applied));
        await expect(decideTriage(server.context, 12, 'apply')).resolves.toEqual({ outcome: 'done' });
        expect(server.log).toEqual(['POST /api/issues/12/triage/apply']);
        expect(server.puts).toEqual([['12', applied]]);
        expect(server.refreshed).toEqual([]);
    });

    it('ignores it the same way', async () => {
        const server = setup(() => json(200, detail()));
        await expect(decideTriage(server.context, 12, 'ignore')).resolves.toEqual({ outcome: 'done' });
        expect(server.log).toEqual(['POST /api/issues/12/triage/ignore']);
    });

    it('sends nothing offline', async () => {
        const server = setup(() => json(200), { connected: false });
        await expect(decideTriage(server.context, 12, 'apply')).resolves.toEqual({ outcome: 'offline' });
        expect(server.log).toEqual([]);
        expect(server.refreshed).toEqual([]);
    });

    it('reads the issue again after a refusal, no answer, or a body it can’t read', async () => {
        const refused = setup(() => json(403, { code: 'forbidden' }));
        await expect(decideTriage(refused.context, 12, 'apply')).resolves.toEqual({
            outcome: 'refused',
            reason: 'http-403',
        });
        expect(refused.refreshed).toEqual(['12']);
        const lost = setup(() => 'drop');
        await expect(decideTriage(lost.context, 12, 'apply')).resolves.toEqual({ outcome: 'no-answer' });
        expect(lost.log).toEqual(['POST /api/issues/12/triage/apply']);
        expect(lost.refreshed).toEqual(['12']);
        const odd = setup(() => json(200, { ok: true }));
        await expect(decideTriage(odd.context, 12, 'apply')).resolves.toEqual({ outcome: 'done' });
        expect(odd.puts).toEqual([]);
        expect(odd.refreshed).toEqual(['12']);
    });
});

describe('deleting an issue', () => {
    it('takes its Board row out at once', async () => {
        const server = setup(() => json(200, { ok: true }));
        await expect(deleteIssue(server.context, 12)).resolves.toEqual({ outcome: 'done' });
        expect(server.log).toEqual(['DELETE /api/issues/12']);
        expect(server.confirmed).toEqual([{ collection: ISSUES, scope: '', key: '12', deleted: true }]);
        // The screen reads it again only once it has left (`forgetIssue`).
        expect(server.refreshed).toEqual([]);
        forgetIssue(server.context, 12);
        expect(server.refreshed).toEqual(['12']);
    });

    it('takes a 404 as done: it is gone already', async () => {
        const server = setup(() => json(404, { code: 'issues.not_found' }));
        await expect(deleteIssue(server.context, 12)).resolves.toEqual({ outcome: 'done' });
        expect(server.confirmed).toHaveLength(1);
    });

    it('keeps the row on a refusal or no answer, and reads the issue again', async () => {
        const refused = setup(() => json(403));
        await expect(deleteIssue(refused.context, 12)).resolves.toEqual({ outcome: 'refused', reason: 'http-403' });
        expect(refused.confirmed).toEqual([]);
        expect(refused.refreshed).toEqual(['12']);
        const lost = setup(() => 'drop');
        await expect(deleteIssue(lost.context, 12)).resolves.toEqual({ outcome: 'no-answer' });
        expect(lost.confirmed).toEqual([]);
        expect(lost.log).toHaveLength(1);
    });

    it('sends nothing offline', async () => {
        const server = setup(() => json(200), { connected: false });
        await expect(deleteIssue(server.context, 12)).resolves.toEqual({ outcome: 'offline' });
        expect(server.log).toEqual([]);
        expect(server.confirmed).toEqual([]);
    });
});

describe('deleting a file', () => {
    it('takes it out of the held detail at once, then reads the issue again', async () => {
        const server = setup(() => json(200, { ok: true }));
        await expect(deleteIssueFile(server.context, '12', 'a 1/x')).resolves.toEqual({ outcome: 'done' });
        expect(server.log).toEqual(['DELETE /api/issue-attachments/a%201%2Fx']);
        const server2 = setup(() => json(200, { ok: true }));
        await deleteIssueFile(server2.context, '12', 'a1');
        expect(server2.puts.map(([, item]) => item.attachments.map((file) => file.id))).toEqual([['a2']]);
        expect(server2.refreshed).toEqual(['12']);
    });

    it('keeps it on a refusal and reads the issue again', async () => {
        const server = setup(() => json(403, { code: 'issues.attachment_delete_own' }));
        await expect(deleteIssueFile(server.context, '12', 'a1')).resolves.toEqual({
            outcome: 'refused',
            reason: 'http-403',
        });
        expect(server.puts).toEqual([]);
        expect(server.refreshed).toEqual(['12']);
    });

    it('takes a 404 as done, with no detail held to change', async () => {
        const server = setup(() => json(404));
        server.forget();
        await expect(deleteIssueFile(server.context, '12', 'a1')).resolves.toEqual({ outcome: 'done' });
        expect(server.puts).toEqual([]);
    });

    it('sends nothing offline', async () => {
        const server = setup(() => json(200), { connected: false });
        await expect(deleteIssueFile(server.context, '12', 'a1')).resolves.toEqual({ outcome: 'offline' });
        expect(server.log).toEqual([]);
        expect(server.refreshed).toEqual([]);
    });
});
