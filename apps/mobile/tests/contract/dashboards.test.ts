import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { DASHBOARD_ROUTE_CODES } from '@socio/shared/dashboards/api';
import { tableRowKey } from '@socio/shared/dashboards/blocks';
import { readDashboardDefinition } from '@socio/shared/dashboards/definition';

import { openCacheDb } from '../../src/data';
import { createAuthedFetch } from '../../src/net/authed-fetch';
import { memoryJarStore, openCookieJar } from '../../src/net/cookie-jar';
import type { FetchFunction } from '../../src/net/fetch-function';
import { readJson } from '../../src/net/read-body';
import { SIGN_IN_PATH } from '../../src/net/sign-in';
import { dashboardBlocks, dashboardGroups } from '../../src/shell/dashboards';
import { createDashboardCopies } from '../../src/sync/dashboard-copies';
import { createDashboardReader, detailKey, readDashboardList } from '../../src/sync/dashboard-reader';
import { createLiveDashboardSource, DashboardSourceError } from '../../src/sync/dashboard-source';
import { createNodeSqliteDriver } from '../helpers/node-sqlite-driver';
import { CACHE_KEY } from '../sync/helpers';

// The dashboards' contract test (CB-452 wave 1): the live source, the reader
// and the view models against a real local Socio server with the
// `dashboards` flag on, seeded by `node apps/mobile/e2e/servers.mjs
// --dashboards` (Ada's personal "Acme sales" and draft "Ideas", and Ben's
// "Team sales" in Ada's Space, whose payouts block Ada can't read). It
// needs `pnpm run build`, and runs only when SOCIO_CONTRACT_CREDENTIALS
// names the credentials file servers.mjs wrote with its `dashboards`; CI
// skips it.

const CREDENTIALS = process.env.SOCIO_CONTRACT_CREDENTIALS;

interface Credentials {
    password: string;
    accounts: { email: string }[];
    servers: { origin: string }[];
    dashboards?: Record<
        string,
        {
            personalId: string;
            draftId: string;
            spaceDashboardId: string;
            ownSpaceDashboardId: string;
            failingDraftId: string;
            staleId: string;
            spaceId: string;
            ordersDatasetId: string;
        }
    >;
}

const credentials = CREDENTIALS === undefined ? null : (JSON.parse(readFileSync(CREDENTIALS, 'utf8')) as Credentials);
const seeded = credentials?.dashboards?.A;

const nodeFetch: FetchFunction = (url, init) => fetch(url, init as RequestInit);

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        await cleanup();
    }
});

async function setup() {
    const origin = credentials!.servers[0]!.origin;
    const jar = await openCookieJar({ origin, store: memoryJarStore() });
    const request = createAuthedFetch({
        origin,
        jar,
        fetch: nodeFetch,
        userAgent: 'Socio/0.1.0 (contract test)',
        signal: new AbortController().signal,
    });
    await readJson(
        await request(SIGN_IN_PATH, {
            method: 'POST',
            json: { email: credentials!.accounts[0]!.email, password: credentials!.password },
        }),
    );
    const directory = mkdtempSync(join(tmpdir(), 'socio-dashboards-contract-'));
    const opened = await openCacheDb(createNodeSqliteDriver(), directory, CACHE_KEY);
    const copies = createDashboardCopies({ db: opened.db, fetch: request });
    cleanups.push(async () => {
        await copies.close();
        await opened.db.close();
        rmSync(directory, { recursive: true, force: true });
    });
    return { source: createLiveDashboardSource({ fetch: request }), copies, request };
}

describe.skipIf(seeded === undefined)('dashboards against a seeded server', () => {
    it('lists Ada’s dashboards: her own (the draft marked), then the Space’s', async () => {
        const { source, copies } = await setup();
        const state = await readDashboardList(source, copies, () => {});
        expect(state.error).toBeNull();
        const groups = dashboardGroups(state.list!.dashboards, [{ id: seeded!.spaceId, name: 'Space' }]);
        expect(groups.map((group) => group.key)).toEqual(['personal', seeded!.spaceId]);
        const personal = groups[0]!.rows;
        expect(personal.find((row) => row.id === seeded!.personalId)?.draft).toBe(false);
        expect(personal.find((row) => row.id === seeded!.draftId)?.draft).toBe(true);
        expect(groups[1]!.rows.map((row) => row.id).sort()).toEqual(
            [seeded!.spaceDashboardId, seeded!.ownSpaceDashboardId, seeded!.failingDraftId].sort(),
        );
        expect(copies.known().list?.rows).toHaveLength(6);
    });

    it('reads a dashboard with its ETag (a 304 the second time), runs it, and keeps both', async () => {
        const { source, copies } = await setup();
        const first = await source.read(seeded!.personalId, null);
        expect(first.status).toBe('fresh');
        const tag = first.status === 'fresh' ? first.tag : null;
        expect(tag).toMatch(/^W\//);
        expect((await source.read(seeded!.personalId, tag)).status).toBe('unchanged');

        const reader = createDashboardReader({ source, copies, id: seeded!.personalId });
        await reader.open();
        const state = reader.state();
        expect(state.error).toBeNull();
        expect(state.run?.version).toBe(state.dashboard?.dashboard.version);
        const views = dashboardBlocks({
            definition: state.definition!,
            run: state.run,
            failed: null,
            open: {},
            details: {},
            now: Date.now(),
        });
        const kinds = Object.fromEntries(views.map((view) => [view.name, view.kind]));
        expect(kinds).toMatchObject({
            kpis: 'tiles',
            health: 'status',
            by_month: 'chart',
            trend: 'chart',
            by_region: 'table',
            checks: 'checks',
            summary: 'text',
            notes: 'notes',
        });
        const tiles = views.find((view) => view.name === 'kpis');
        expect(tiles?.kind === 'tiles' && tiles.state).toBeNull();
        expect(tiles?.kind === 'tiles' && tiles.tiles[0]!.value).toMatch(/\d/);
        const chart = views.find((view) => view.name === 'by_month');
        expect(chart?.kind === 'chart' && chart.chart?.model.labels.length).toBeGreaterThan(6);
        reader.close();
        const kept = copies.held(seeded!.personalId);
        expect(kept?.run?.version).toBe(kept?.dashboard.dashboard.version);
        expect(kept?.tag).toBe(tag);
    });

    it('opens a table row to its detail, and saves the person’s choices', async () => {
        const { source, copies } = await setup();
        const reader = createDashboardReader({ source, copies, id: seeded!.personalId });
        await reader.open();
        const answer = reader.state().run!.blocks.by_region;
        expect(answer?.status).toBe('ok');
        // The row's key as the table makes it (`tableRowKey`): a result's rows carry none of their own.
        const row = answer?.status === 'ok' ? tableRowKey(answer.result, answer.result.rows[0]!, 'region') : '';
        expect(row).toContain('"');
        reader.toggleRow('by_region', row);
        await expect
            .poll(() => reader.state().details[detailKey('by_region', row)]?.status, { timeout: 10_000 })
            .toBe('ready');
        const detail = reader.state().details[detailKey('by_region', row)];
        expect(detail?.status === 'ready' && detail.answer.status).toBe('ok');
        reader.choose('basis', 'accrual');
        await expect.poll(() => reader.state().running, { timeout: 10_000 }).toBe(false);
        expect(reader.state().run?.params).toMatchObject({ basis: 'accrual' });
        reader.close();
        // The close saved what waited: the next read carries the person's state.
        await expect
            .poll(
                async () => {
                    const read = await source.read(seeded!.personalId, null);
                    return read.status === 'fresh' ? read.response.state?.params?.basis : null;
                },
                { timeout: 10_000 },
            )
            .toBe('accrual');
        const { version } = reader.state().dashboard!.dashboard;
        await source.saveState(seeded!.personalId, { params: { basis: 'cash' }, open: { by_region: [] } }, version);
    });

    it('keeps an open row over a new version of its table, and ignores a save from the version before', async () => {
        const { source, copies, request } = await setup();
        const id = seeded!.personalId;
        const read = async () => {
            const answer = await source.read(id, null);
            if (answer.status !== 'fresh') {
                throw new Error('A read without a tag is always fresh.');
            }
            return answer.response;
        };
        const open = async () => (await read()).state?.open?.by_region ?? [];
        const save = async (baseVersion: number, definition: unknown) => {
            const saved = await request(`/api/dashboards/${id}`, { method: 'PUT', json: { baseVersion, definition } });
            expect(saved.status).toBe(200);
        };
        const { dashboard } = await read();
        await source.saveState(id, { open: { by_region: [] } }, dashboard.version);
        const reader = createDashboardReader({ source, copies, id });
        await reader.open();
        const answer = reader.state().run!.blocks.by_region;
        const row = answer?.status === 'ok' ? tableRowKey(answer.result, answer.result.rows[0]!, 'region') : '';
        expect(row).toContain('"');
        reader.toggleRow('by_region', row);
        reader.close();
        await expect.poll(open, { timeout: 10_000 }).toEqual([row]);

        // Another title: a new version, with the same table in it.
        await save(dashboard.version, { ...(dashboard.definition as object), title: 'Acme sales, renamed' });
        const next = (await read()).dashboard.version;
        expect(next).toBe(dashboard.version + 1);
        expect(await open()).toEqual([row]);
        // What a phone sends that still shows the version before changes nothing.
        await source.saveState(id, { open: { by_region: [] } }, dashboard.version);
        expect(await open()).toEqual([row]);
        const again = createDashboardReader({ source, copies, id });
        await again.open();
        expect(again.state().open.by_region).toEqual([row]);
        again.close();

        await source.saveState(id, { open: { by_region: [] } }, next);
        expect(await open()).toEqual([]);
        await save(next, dashboard.definition);
    });

    it('answers no_access for the block over Ben’s payouts, and draws the rest', async () => {
        const { source, copies } = await setup();
        const reader = createDashboardReader({
            source,
            copies,
            id: seeded!.spaceDashboardId,
        });
        await reader.open();
        const state = reader.state();
        expect(state.run?.blocks.payouts).toEqual({ status: 'no_access', source: 'Payouts' });
        const views = dashboardBlocks({
            definition: state.definition!,
            run: state.run,
            failed: null,
            open: {},
            details: {},
            now: Date.now(),
        });
        const payouts = views.find((view) => view.name === 'payouts');
        expect(payouts?.kind === 'tiles' && payouts.state?.kind).toBe('no-access');
        const kpis = views.find((view) => view.name === 'kpis');
        expect(kpis?.kind === 'tiles' && kpis.state).toBeNull();
        reader.close();
    });

    it('publishes Ada’s draft and returns it to draft, on the screen, in its copy and in the list', async () => {
        const { source, copies } = await setup();
        await readDashboardList(source, copies, () => {});
        const reader = createDashboardReader({ source, copies, id: seeded!.draftId });
        await reader.open();
        for (const [action, status] of [
            ['publish', 'published'],
            ['draft', 'draft'],
        ] as const) {
            const asked = await reader.ask(action);
            expect(asked).toMatchObject({ status: 'ready', others: 0 });
            const version = asked.status === 'ready' ? asked.dashboard.version : 0;
            expect(await reader.act(action, version)).toEqual({ status: 'done' });
            expect(reader.state().dashboard?.dashboard.status).toBe(status);
            expect(copies.held(seeded!.draftId)?.dashboard.dashboard.status).toBe(status);
            const row = copies.known().list?.rows?.find((item) => item.id === seeded!.draftId);
            expect(row?.status).toBe(status);
        }
        // A version the person wasn't asked about is never published.
        const behind = await source.act(seeded!.draftId, 'publish', 1).catch((e: unknown) => e);
        expect(behind).toMatchObject({ kind: 'refused', code: DASHBOARD_ROUTE_CODES.conflict });
        await reader.refresh();
        expect(reader.state().dashboard?.dashboard.status).toBe('draft');
        // Ada isn't the owner of the Space's one: she may do neither, and the server says so.
        const team = await source.read(seeded!.spaceDashboardId, null);
        const shared = team.status === 'fresh' ? team.response.dashboard : null;
        expect([shared?.canReturnToDraft, shared?.canUnshare]).toEqual([undefined, undefined]);
        const refused = await source.act(seeded!.spaceDashboardId, 'unshare', shared!.version).catch((e: unknown) => e);
        expect(refused).toMatchObject({ kind: 'refused', code: DASHBOARD_ROUTE_CODES.forbidden });
        reader.close();
    });

    it('counts who loses the Space’s dashboard of Ada’s, returns it to draft and publishes it again', async () => {
        const { source, copies } = await setup();
        const { ownSpaceDashboardId: id, spaceId } = seeded!;
        const reader = createDashboardReader({ source, copies, id });
        await reader.open();
        const asked = await reader.ask('draft');
        expect(asked.status === 'ready' && asked.others).toBeGreaterThan(0);
        const others = asked.status === 'ready' ? asked.others : null;
        expect(await reader.act('draft', reader.state().dashboard!.dashboard.version)).toEqual({ status: 'done' });
        // Published, the same people would see it.
        expect(await reader.ask('publish')).toMatchObject({ status: 'ready', others });
        expect(await reader.act('publish', reader.state().dashboard!.dashboard.version)).toEqual({ status: 'done' });
        expect(reader.state().dashboard?.dashboard).toMatchObject({ status: 'published', canUnshare: true });
        // Out of its Space, and shared back.
        expect(await reader.act('unshare', reader.state().dashboard!.dashboard.version)).toEqual({ status: 'done' });
        expect(await reader.ask('share')).toMatchObject({ status: 'ready' });
        expect(await reader.gain(spaceId)).toMatchObject({ others });
        const { version } = reader.state().dashboard!.dashboard;
        expect(await reader.act('share', version, spaceId)).toEqual({ status: 'done' });
        expect(reader.state().dashboard?.dashboard).toMatchObject({ status: 'published', spaceId });
        reader.close();
    });

    it('is refused to share a published one whose blocking check fails now, with the check’s figures', async () => {
        const { source, copies } = await setup();
        const reader = createDashboardReader({ source, copies, id: seeded!.staleId });
        await reader.open();
        const { version } = reader.state().dashboard!.dashboard;
        const outcome = await reader.act('share', version, seeded!.spaceId);
        const [check] = outcome.status === 'failed' ? outcome.error.checks : [];
        expect(check).toMatchObject({ label: 'Every return has a region', status: 'fail', rows: 4, unmatched: 1 });
        expect(reader.state().dashboard?.dashboard).toMatchObject({ status: 'published', spaceId: null });
        reader.close();
    });

    it('is refused a draft whose blocking check fails, with the check’s figures', async () => {
        const { source, copies } = await setup();
        const { failingDraftId: id } = seeded!;
        const reader = createDashboardReader({ source, copies, id });
        await reader.open();
        const outcome = await reader.act('publish', reader.state().dashboard!.dashboard.version);
        const [check] = outcome.status === 'failed' ? outcome.error.checks : [];
        expect(check).toMatchObject({ label: 'Every order has a region', status: 'fail', unmatched: 7 });
        expect(reader.state().dashboard?.dashboard.status).toBe('draft');
        reader.close();
    });

    it('reads definitions a client can read, and refuses a dashboard that isn’t there by its code', async () => {
        const { source } = await setup();
        const read = await source.read(seeded!.spaceDashboardId, null);
        expect(read.status === 'fresh' && readDashboardDefinition(read.response.dashboard.definition)).not.toBeNull();
        const refused = await source.read('db_missing', null).catch((error: unknown) => error);
        expect(refused).toBeInstanceOf(DashboardSourceError);
        expect((refused as DashboardSourceError).code).toBe(DASHBOARD_ROUTE_CODES.notFound);
    });
});
