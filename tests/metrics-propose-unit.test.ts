/**
 * `propose_unit`: what a column holds is asked of the person who manages its
 * dataset, on a card, and saved as them. Nothing from the data is in the
 * request, and nobody hears of a dashboard they can't see.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Context } from 'effect';
import { afterEach, expect, it, vi } from 'vitest';

import type { DotTurn } from '@socio/foundation/turns/turn';
import { approvalText, type ApprovalWordsT } from '@socio/shared/approval-words';
import { APPROVAL_CAPABILITIES } from '@socio/shared/approvals';
import { columnUnitOutcome, columnUnitText } from '@socio/shared/metrics/column-unit';

import english from '../packages/i18n/locales/en-US/approvals.requests.json' with { type: 'json' };
import { approvalNotice } from '../src/server/approvals/notices.js';
import { approvalsView } from '../src/server/approvals/views.js';
import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { LegacyModuleContext } from '../src/server/composition/base.js';
import { dashboardsService } from '../src/server/dashboards/module.js';
import { Flags } from '../src/server/flags/contract.js';
import { metricAgentTools } from '../src/server/metrics/module.js';

import { makeTestRuntime } from './helpers/test-runtime.js';
import { asFigure } from './support/figures.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

type Answer = Record<string, unknown> & { id: string; message: string; outcome?: string; status?: string };
/** A value of the column that nothing may repeat. */
const CANARY = 731_337;

async function world(flags: Record<string, boolean> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'metrics-units-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { workspace, platform, edge, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: 'secret-0123456789abcdef-units',
            data: { userDataDir: dir },
            deploymentKind: 'internal',
            featureFlags: { metrics: true, dashboards: true, 'datasets-in-spaces': true, ...flags },
        },
    });
    cleanup.push(dispose);
    DEFAULT_MOCK_USERS.forEach((user) => workspace.recordUser(user));
    const dot = workspace.dots()[0]!;
    const { data, approvals } = platform;
    const { id: dataset } = data.createDataset('alice', { name: 'Acme sales' });
    data.setGrant('alice', { dotId: dot.id, datasetId: dataset, access: 'write' });
    const writer = { kind: 'dot' as const, userId: 'alice', dotId: dot.id };
    const columns = [
        { name: 'id', type: 'TEXT' as const, primaryKey: true },
        { name: 'day', type: 'DATETIME' as const },
        { name: 'amount', type: 'INTEGER' as const },
        { name: 'rate', type: 'REAL' as const },
    ];
    await data.write(writer, dataset, { op: 'create_table', input: { table: 'payments', columns } });
    const rows = [{ id: 'a', day: '2026-01-02T00:00:00Z', amount: CANARY, rate: 0.5 }];
    await data.write(writer, dataset, { op: 'insert', table: 'payments', rows });
    // Bob reads it with the Space, and manages nothing of it.
    await data.updateDataset('alice', dataset, { sharedSpaceId: dot.spaceId! });

    const tools = (userId: string) => {
        const threadId = `${userId}-chat`;
        if (!workspace.thread(threadId)) {
            workspace.bindThread(threadId, dot.id, 'Test', userId);
        }
        const turn = {
            userId,
            dot,
            threadId,
            channel: false,
            purpose: 'chat',
            signal: new AbortController().signal,
            toolNames: () => [],
            check: () => {},
        } as unknown as DotTurn;
        const off = platform.dotExtensions.toolsOff!(turn);
        return platform.dotExtensions.tools(turn).filter((tool) => !off.has(tool.name));
    };
    const money = { dataset, table: 'payments', column: 'amount', kind: 'currency', currency: 'USD', minorUnits: true };
    const propose = (input: object = {}, userId = 'alice') =>
        (tools(userId).find((tool) => tool.name === 'propose_unit')!.execute as (input: object) => Promise<Answer>)({
            ...money,
            ...input,
        });
    const field = (name = 'amount') =>
        data.fieldSettingsFor('alice', dataset, 'payments').fields.find((one) => one.field === name)!;
    const context = Context.get(edge.services, LegacyModuleContext);
    const dashboards = dashboardsService(context);
    const dashboard = (userId: string, title: string, measure: string, table = 'payments') =>
        dashboards.create(userId, {
            definition: {
                schema: 1,
                title,
                sources: { sales: { dataset, table } },
                blocks: {
                    total: {
                        type: 'tiles',
                        title: 'Total',
                        query: { source: 'sales', measures: [{ name: 'total', op: 'sum', field: measure }] },
                        tiles: [{ measure: 'total', label: 'Total' }],
                    },
                },
                layout: { rows: [{ blocks: ['total'] }] },
            },
        } as never);
    return {
        ...{ dot, data, dataset, approvals, platform, workspace, context },
        ...{ tools, propose, field, dashboard, dashboards, writer },
    };
}

const t = ((key: string, values: Record<string, unknown> = {}) => {
    const [, name] = key.split(':') as [string, string];
    const [group, one] = name.split('.') as ['column', keyof (typeof english)['column']];
    return english[group][one].replace(/\{\{(\w+)\}\}/g, (_, value: string) => String(values[value]));
}) as ApprovalWordsT;

it('asks the person on a card, with a made-up number, and saves it as them once approved', async () => {
    const f = await world();
    await f.approvals.setPolicy('alice', f.dot.id, APPROVAL_CAPABILITIES.columnUnit, 'bypass').catch(() => undefined);
    const asked = await f.propose();
    expect(asked).toMatchObject({ status: 'pending_approval' });
    expect(f.field().version).toBe(0);
    const view = await f.approvals.get(asked.id, 'alice', { onCard: true });
    expect(view).toMatchObject({
        status: 'pending',
        summary: 'Say that “amount” in “Acme sales”, table “payments”, holds money in USD, stored in cents',
        details: [
            'A made-up example: a stored 1250 would read as $12.50.',
            'Figures from this column read differently at once, for everyone who sees them.',
            'You can change it back any time: on the dataset’s page, in the Fields section below the rows.',
        ],
    });
    // Its words say the same in English, for every kind.
    expect(approvalText(view, t, 'en-US')).toEqual({ summary: view.summary, details: view.details });
    // Asked again, the same card waits.
    expect(await f.propose()).toMatchObject({ status: 'waiting_for_approval', id: asked.id });

    const done = await f.approvals.decide(asked.id, 'alice', true);
    expect(done).toMatchObject({ status: 'approved', outcome: '“amount” now reads as US dollars, stored in cents.' });
    expect(f.field()).toMatchObject({ kind: 'currency', settings: { currency: 'USD', minorUnits: true }, version: 1 });
    // Said now, so it isn't asked again; the person can still take it back.
    expect(await f.propose()).toMatchObject({ outcome: 'conflict', message: expect.stringContaining('money in USD') });
    const back = { schema: 1, kind: 'number', settings: {}, baseVersion: 1 };
    expect(await f.data.saveFieldSetting('alice', f.dataset, 'payments', 'amount', back)).toMatchObject({ ok: true });
    expect(f.field()).toMatchObject({ kind: 'number', settings: {} });

    // Nothing of it holds a value from the data: not the request, its audit, the chat's answer or the note.
    const stored = f.workspace.db.prepare('SELECT * FROM approval_requests').all();
    const audit = f.workspace.db.prepare('SELECT * FROM approval_audit').all();
    expect(JSON.stringify([asked, view, done, stored, audit])).not.toMatch(asFigure(CANARY));
});

it('says the same in its words as in its English', () => {
    const at = { dataset: 'Acme', table: 'payments', column: 'x' };
    for (const unit of [
        { kind: 'currency', currency: 'USD', minorUnits: true },
        { kind: 'currency', currency: 'USD', minorUnits: false },
        { kind: 'currency', currency: 'JPY', minorUnits: false },
        { kind: 'currency', currency: 'KWD', minorUnits: true },
        { kind: 'percent', currency: null, minorUnits: false },
        { kind: 'number', currency: null, minorUnits: false },
    ] as const) {
        const stored = columnUnitText({ ...at, ...unit });
        const words = { code: 'column.unit' as const, values: { ...at, ...unit } };
        expect(approvalText({ ...stored, words }, t, 'en-US')).toEqual(stored);
    }
    const money = (currency: string, minorUnits: boolean) => {
        const unit = { ...at, kind: 'currency' as const, currency, minorUnits };
        return [columnUnitText(unit).summary.split('holds ')[1], columnUnitOutcome(unit)];
    };
    expect(money('USD', false)).toEqual([
        'money in USD, not stored in cents',
        '“x” now reads as US dollars, not stored in cents.',
    ]);
    expect(money('JPY', false)).toEqual(['money in JPY', '“x” now reads as Japanese yen.']);
    expect(columnUnitText({ ...at, kind: 'percent', currency: null, minorUnits: false }).details[0]).toContain(
        'a stored 0.12 would read as 12%',
    );
});

it('names on the card only dashboards its person sees now, stores none, and never tells the socio', async () => {
    const f = await world();
    await f.dashboard('alice', 'Sales by month', 'amount');
    await f.dashboard('alice', 'Rates', 'rate');
    await f.dashboard('bob', 'Private to Bob', 'amount');
    const asked = await f.propose();
    const link = `/data/datasets/${f.dataset}?table=payments`;
    const seen = (await f.approvals.get(asked.id, 'alice', { onCard: true })).affects;
    expect(seen).toEqual({ link, dashboards: ['Sales by month'], more: 0 });
    for (const title of ['B', 'C', 'D', 'E', 'F', 'G']) {
        await f.dashboard('alice', title, 'amount');
    }
    const { affects } = await f.approvals.get(asked.id, 'alice', { onCard: true });
    expect(affects!.dashboards).toHaveLength(5);
    expect(affects!.more).toBe(2);
    const stored = f.workspace.db.prepare('SELECT * FROM approval_requests').all();
    expect(JSON.stringify([asked, stored])).not.toMatch(/Sales by month|Private to Bob/);
    // A message can't show it, so it is decided in Socio.
    const view = await f.approvals.get(asked.id, 'alice', { onCard: true });
    expect(approvalNotice(view)).toContain('Decide on its card in Socio');
    await expect(f.approvals.decide(asked.id, 'alice', true, 'message')).rejects.toThrow('Decide on its card');
    // Once decided, it changes nothing more.
    expect(await f.approvals.decide(asked.id, 'alice', false)).not.toHaveProperty('affects');
    expect(f.field().version).toBe(0);
});

it('asks nobody who can’t set it, and says why', async () => {
    const f = await world();
    const alice = DEFAULT_MOCK_USERS.find((user) => user.id === 'alice')!.name;
    // Bob reads the dataset and doesn't manage it: they are told who does.
    const { proposeUnit } = metricAgentTools(f.context);
    const bob = { kind: 'user' as const, userId: 'bob', agent: true as const };
    const his = { dataset: f.dataset, table: 'payments', column: 'amount', kind: 'number' as const };
    expect(await proposeUnit(bob, his)).toMatchObject({
        outcome: 'forbidden',
        message: expect.stringContaining(`${alice} manages “Acme sales”`),
    });
    expect(await f.propose({ currency: undefined })).toMatchObject({ outcome: 'invalid' });
    expect(await f.propose({ column: 'nothing' })).toMatchObject({ outcome: 'not_found' });
    expect(await f.propose({ dataset: 'none' })).toMatchObject({ outcome: 'not_found' });
    // Cents are whole numbers.
    expect(await f.propose({ column: 'rate' })).toMatchObject({ outcome: 'invalid' });
    expect(await f.propose({ column: 'day', kind: 'percent' })).toMatchObject({ outcome: 'invalid' });
    expect(f.workspace.db.prepare('SELECT count(*) AS n FROM approval_requests').get()).toEqual({ n: 0 });

    const unset = await world({ 'datasets-in-spaces': false });
    expect(await unset.propose()).toMatchObject({
        outcome: 'forbidden',
        message: expect.stringContaining('no screen'),
    });
});

it('completes money that lacks its currency, and keeps its label and decimals', async () => {
    const f = await world();
    const half = { schema: 1, kind: 'currency', label: 'Paid', settings: { decimals: 0 }, baseVersion: 0 };
    expect(await f.data.saveFieldSetting('alice', f.dataset, 'payments', 'amount', half)).toMatchObject({ ok: true });
    const asked = await f.propose();
    // Its example is as the column will read, in both.
    const view = await f.approvals.get(asked.id, 'alice');
    expect(view.details[0]).toBe('A made-up example: a stored 1250 would read as $13.');
    expect(approvalText(view, t, 'en-US').details).toEqual(view.details);
    expect(await f.approvals.decide(asked.id, 'alice', true)).toMatchObject({ status: 'approved' });
    const settings = { currency: 'USD', minorUnits: true, decimals: 0 };
    expect(f.field()).toMatchObject({ label: 'Paid', kind: 'currency', settings, version: 2 });
});

it('makes one card of the same question asked at once', async () => {
    const f = await world();
    const asked = await Promise.all([f.propose(), f.propose()]);
    expect(asked.map((one) => one.status).sort()).toEqual(['pending_approval', 'waiting_for_approval']);
    expect(asked[0].id).toBe(asked[1].id);
    expect(await f.approvals.list('alice', { status: 'pending' })).toHaveLength(1);
});

it('labels a detail’s rows as the query answers them: never by a binary key', async () => {
    const f = await world();
    const columns = [
        { name: 'id', type: 'BLOB' as const, primaryKey: true },
        { name: 'amount', type: 'INTEGER' as const },
        { name: 'kind', type: 'TEXT' as const },
    ];
    // Shared, a socio's change to it would wait for approval.
    await f.data.updateDataset('alice', f.dataset, { sharedSpaceId: null });
    await f.data.write(f.writer, f.dataset, { op: 'create_table', input: { table: 'scans', columns } });
    const query = { source: 's', groupBy: [{ field: 'kind' }], measures: [{ name: 'n', op: 'count' }] };
    const block = {
        ...{ type: 'table', title: 'Scans', query, label: { column: 'kind', label: 'Kind' } },
        ...{ columns: [{ column: 'n', label: 'N' }], detail: { query: { source: 's' } } },
    };
    const sources = { s: { dataset: f.dataset, table: 'scans' } };
    const definition = {
        schema: 1,
        title: 'Scans',
        sources,
        blocks: { b: block },
        layout: { rows: [{ blocks: ['b'] }] },
    };
    await f.dashboards.create('alice', { definition } as never);
    const using = (column: string) => f.dashboards.using('alice', { dataset: f.dataset, table: 'scans', column });
    expect(await using('amount')).toEqual(['Scans']);
    expect(await using('id')).toEqual([]);
});

it('takes a column in any case as the one it is', async () => {
    const f = await world();
    await f.dashboard('alice', 'Sales', 'amount');
    const asked = await f.propose({ column: 'AMOUNT' });
    expect(asked).toMatchObject({ status: 'pending_approval' });
    const view = await f.approvals.get(asked.id, 'alice', { onCard: true });
    expect(view.affects).toMatchObject({ dashboards: ['Sales'] });
    expect(view.summary).toContain('“amount” in “Acme sales”, table “payments”');
    expect(await f.approvals.decide(asked.id, 'alice', true)).toMatchObject({ status: 'approved' });
    expect(f.field()).toMatchObject({ kind: 'currency', version: 1 });
});

it('says how a currency of thousandths is stored', async () => {
    const f = await world();
    const dinars = { schema: 1, kind: 'currency', settings: { currency: 'KWD', minorUnits: true }, baseVersion: 0 };
    await f.data.saveFieldSetting('alice', f.dataset, 'payments', 'amount', dinars);
    expect((await f.propose()).message).toContain('holds: money in KWD, stored in its smallest unit.');
});

it('counts no rows to ask or to save', async () => {
    const f = await world();
    const detail = vi.spyOn(f.data, 'detailFor');
    await f.approvals.decide((await f.propose()).id, 'alice', true);
    expect(detail).toHaveBeenCalled();
    expect(detail.mock.calls.every(([, , options]) => options?.counts === false)).toBe(true);
});

it('changes nothing when the person could no longer change it back', async () => {
    const f = await world();
    const asked = await f.propose();
    const flags = f.context.services.get(Flags);
    const enabled = flags.enabled.bind(flags);
    vi.spyOn(flags, 'enabled').mockImplementation(
        (flag, userId) => flag !== 'datasets-in-spaces' && enabled(flag, userId),
    );
    const decided = await f.approvals.decide(asked.id, 'alice', true);
    expect(decided).toMatchObject({ status: 'failed', outcome: expect.stringContaining('Nothing was changed') });
    expect(f.field().version).toBe(0);
});

it('changes nothing when someone set the column meanwhile', async () => {
    const f = await world();
    const asked = await f.propose();
    const other = { schema: 1, kind: 'currency', settings: { currency: 'EUR' }, baseVersion: 0 };
    await f.data.saveFieldSetting('alice', f.dataset, 'payments', 'amount', other);
    const decided = await f.approvals.decide(asked.id, 'alice', true);
    expect(decided).toMatchObject({ status: 'failed', outcome: expect.stringContaining('Nothing was changed') });
    expect(f.field().settings).toEqual({ currency: 'EUR' });
});

it('files nothing for a connected agent, and says where the person sets it', async () => {
    const f = await world();
    const { proposeUnit } = metricAgentTools(f.context);
    const answer = await proposeUnit(
        { kind: 'user', userId: 'alice', agent: true },
        { dataset: f.dataset, table: 'payments', column: 'amount', kind: 'currency', currency: 'USD' },
    );
    expect(answer).toMatchObject({
        status: 'not_requested',
        message: expect.stringMatching(/^Nothing was asked or changed/),
        link: `/data/datasets/${f.dataset}?table=payments`,
    });
    expect(f.workspace.db.prepare('SELECT count(*) AS n FROM approval_requests').get()).toEqual({ n: 0 });
});

it.each(['metrics', 'dashboards'])('is nowhere while %s are off', async (flag) => {
    const f = await world({ [flag]: false });
    expect(f.tools('alice').map((tool) => tool.name)).not.toContain('propose_unit');
    const { flags: flagged } = f.platform as unknown as {
        flags: { enabled: (flag: string, userId: string) => boolean };
    };
    const listed = async () =>
        (await approvalsView({ approvals: f.approvals, flags: flagged as never }, 'alice')).capabilities.map(
            ({ id }) => id,
        );
    expect(await listed()).not.toContain(APPROVAL_CAPABILITIES.columnUnit);
});
