import { describe, expect, it, vi } from 'vitest';

import type { DashboardResponse, DashboardStateBody } from '@socio/shared/dashboards/api';
import { salesDashboard, salesDetail, salesRun } from '@socio/shared/dashboards/definition-fixtures';
import { standIn } from '@socio/shared/dashboards/stand-in';

import { createDashboardCopies } from '../../src/sync/dashboard-copies';
import { createDashboardReader } from '../../src/sync/dashboard-reader';
import { type DashboardSource, DashboardSourceError } from '../../src/sync/dashboard-source';

import { syncSetup } from './helpers';

// An answer or a kept row counts only for the version it belongs to; when in doubt, the row closes.
// Each order of a row's save, its answer, a new version, no answer and a restart, against a server that
// keeps rows as the real one does. Whatever the order, the phone ends with what the server has.

const { by_region } = salesDashboard.blocks;
const withTable = (more: object, title = 'Acme sales') => ({
    ...salesDashboard,
    title,
    blocks: { ...salesDashboard.blocks, by_region: { ...by_region, ...more } },
});
const metrics = { query: { ...by_region.query, measures: [standIn('orders'), standIn('net')] } };
/** What version 3 is, and version 4: whether its table has the same rows, and whether the phone can tell. */
const CHANGES = {
    same: { was: withTable({}), is: withTable({}, 'Renamed'), sameRows: true },
    other: {
        was: withTable({}),
        is: withTable({ query: { ...by_region.query, groupBy: [{ field: 'channel' }] } }),
        sameRows: false,
    },
    metrics: { was: withTable(metrics), is: withTable(metrics, 'Renamed'), sameRows: true },
};
const KEY = 'West';

type Step =
    /** The person opens the row. */
    | 'open'
    /** The save goes out: and arrives, or never does. */
    | 'send'
    | 'send, lost'
    /** What comes back for the save that is out. */
    | 'answer'
    | 'no answer'
    | 'refusal'
    /** Someone saves version 4; the phone hears of it. */
    | 'change'
    | 'hear'
    /** The app closes and starts, over its cache.db: it hears what the server has. */
    | 'restart';

/** Goes through the steps, then lets everything that waits go out and be answered. */
async function after(change: keyof typeof CHANGES, steps: readonly Step[]) {
    const { was, is, sameRows } = CHANGES[change];
    const disk = await syncSetup();
    const server = { version: 3, open: [] as string[] };
    const sent: Array<[rows: unknown, version: number]> = [];
    let arrives = true;
    let settle: ((error?: DashboardSourceError) => void) | null = null;
    const answered = () =>
        ({
            schema: 1,
            dashboard: {
                ...{ id: 'db1', title: 'Acme sales', spaceId: null, ownerUserId: 'u1', status: 'published' },
                ...{ version: server.version, updatedAt: 1, access: { edit: false, publish: false, delete: false } },
                definition: server.version === 3 ? was : is,
            },
            state: { params: {}, open: server.open.length > 0 ? { by_region: [...server.open] } : {} },
        }) as unknown as DashboardResponse;
    const source = {
        read: async (_id: string, tag: string | null) =>
            // Its ETag has the person's state in it, as the server's does.
            tag === JSON.stringify(server)
                ? { status: 'unchanged' }
                : { status: 'fresh', response: answered(), tag: JSON.stringify(server) },
        run: async () => ({ ...salesRun, version: server.version }),
        detail: async () => ({ ...salesDetail, version: server.version }),
        saveState: (_id: string, { open }: DashboardStateBody, version: number) => {
            sent.push([open?.by_region, version]);
            if (arrives && version === server.version) {
                server.open = [...(open?.by_region ?? [])];
            }
            return new Promise<void>((resolve, reject) => {
                settle = (error) => {
                    settle = null;
                    (error ? reject : resolve)(error as never);
                };
            });
        },
    } as unknown as DashboardSource;
    const timers = new Map<number, () => void>();
    let timer = 0;
    const setTimer = (run: () => void) => (timers.set(++timer, run), timer);
    const clearTimer = (at: unknown) => void timers.delete(at as number);
    const fire = () => {
        const due = [...timers.values()];
        timers.clear();
        due.forEach((run) => run());
    };
    const quiet = () => new Promise((resolve) => setTimeout(resolve, 5));
    let copies = createDashboardCopies({ db: disk.db });
    const start = () => createDashboardReader({ source, copies, id: 'db1', setTimer, clearTimer, onError: () => {} });
    let reader = start();
    await reader.open();
    const send = async (reaches: boolean) => {
        arrives = reaches;
        const before = sent.length;
        fire();
        await vi.waitFor(() => expect(sent).toHaveLength(before + 1));
        arrives = true;
    };
    const back = async (error?: DashboardSourceError) => {
        settle!(error);
        await quiet();
    };
    const offline = () => new DashboardSourceError('offline', 'no answer');
    for (const step of steps) {
        switch (step) {
            case 'open':
                reader.toggleRow('by_region', KEY);
                break;
            case 'send':
                await send(true);
                break;
            case 'send, lost':
                await send(false);
                await back(offline());
                break;
            case 'answer':
                await back();
                break;
            case 'no answer':
                await back(offline());
                break;
            case 'refusal':
                await back(new DashboardSourceError('failed', 'Bad request.', 400));
                break;
            case 'change':
                Object.assign(server, { version: 4, open: sameRows ? server.open : [] });
                break;
            case 'hear': {
                // As another screen reads it: this one's read waits for the save that is out.
                const copy = { ...copies.held('db1')!, tag: JSON.stringify(server), dashboard: answered() };
                copies.hearDashboard(copy, copies.ask());
                break;
            }
            case 'restart':
                reader.close();
                await copies.flush();
                await copies.close();
                copies = createDashboardCopies({ db: disk.db });
                reader = start();
                await reader.open();
        }
    }
    const drain = async () => {
        for (let i = 0; i < 4; i += 1) {
            fire();
            await quiet();
            if (settle !== null) {
                await back();
            }
        }
    };
    await drain();
    // A read sends what still waits.
    await reader.refresh();
    await drain();
    const shown = reader.state().open.by_region ?? [];
    expect(reader.state().dashboard?.dashboard.version).toBe(server.version);
    expect(shown, 'as the server has it').toEqual(server.open);
    expect([copies.held('db1')?.unsaved, timers.size, reader.behind()], 'nothing waits').toEqual([undefined, 0, false]);
    reader.close();
    await copies.close();
    await disk.close();
    return `${shown.includes(KEY) ? 'open' : 'closed'}, sent as ${sent.map(([, version]) => version).join(' and ') || 'nothing'}`;
}

describe.each<[order: Step[], same: string, other: string, metrics: string]>([
    // One version.
    [['open', 'send', 'answer'], 'open, sent as 3', 'open, sent as 3', 'open, sent as 3'],
    [['open', 'send, lost', 'restart'], 'open, sent as 3 and 3', 'open, sent as 3 and 3', 'open, sent as 3 and 3'],
    // The server has the row before the change: it says what becomes of it.
    [['open', 'send', 'answer', 'change', 'hear'], 'open, sent as 3', 'closed, sent as 3', 'open, sent as 3'],
    [['open', 'send', 'answer', 'change', 'restart'], 'open, sent as 3', 'closed, sent as 3', 'open, sent as 3'],
    // The change overtakes the answer.
    [['open', 'send', 'change', 'hear', 'answer'], 'open, sent as 3 and 4', 'closed, sent as 3', 'open, sent as 3'],
    [['open', 'send', 'change', 'hear', 'no answer'], 'open, sent as 3 and 4', 'closed, sent as 3', 'open, sent as 3'],
    [['open', 'send', 'change', 'hear', 'refusal'], 'open, sent as 3 and 4', 'closed, sent as 3', 'open, sent as 3'],
    // The change overtakes the save: the server leaves the row out, and the phone hears so.
    [['open', 'change', 'send', 'answer', 'hear'], 'closed, sent as 3', 'closed, sent as 3', 'closed, sent as 3'],
    [['open', 'change', 'send', 'hear', 'answer'], 'open, sent as 3 and 4', 'closed, sent as 3', 'closed, sent as 3'],
    // The phone hears of the change before it sends.
    [['open', 'change', 'hear'], 'open, sent as 4', 'closed, sent as nothing', 'closed, sent as nothing'],
    // Offline, then the change, with and without a restart on either side of it.
    [['open', 'send, lost', 'change', 'hear'], 'open, sent as 3 and 4', 'closed, sent as 3', 'closed, sent as 3'],
    [['open', 'send, lost', 'change', 'restart'], 'open, sent as 3 and 4', 'closed, sent as 3', 'closed, sent as 3'],
    [
        ['open', 'send', 'no answer', 'change', 'restart'],
        'open, sent as 3 and 4',
        'closed, sent as 3',
        'open, sent as 3',
    ],
])('%j', (order, same, other, overMetrics) => {
    it(`of the same table: ${same}`, async () => expect(await after('same', order)).toBe(same));
    it(`of a table with other rows: ${other}`, async () => expect(await after('other', order)).toBe(other));
    it(`of a table over metrics: ${overMetrics}`, async () => expect(await after('metrics', order)).toBe(overMetrics));
});

it('keeps a row the person opens in the newer version while the older save is still out', async () => {
    const order: Step[] = ['open', 'send', 'change', 'hear', 'open', 'answer'];
    expect(await after('other', order)).toBe('open, sent as 3 and 4');
});
