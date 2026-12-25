import { describe, expect, it } from 'vitest';

import { LOCAL_MACHINE_ID, loadMachines, readMachines } from '../../src/net/factory/machines';
import { createPluginConnection } from '../../src/net/factory/plugin-transport';
import type { BrokerConnection } from '../../src/net/factory/waiting';

const GIB = 1024 ** 3;
const snapshot = {
    v: 1,
    at: 1_000,
    host: { load: [2.1, 2.8, 3], cores: 32, memTotal: 64 * GIB, memAvailable: 48 * GIB, gatesRunning: 1, gateQueue: 2 },
    remoteHosts: [
        {
            id: 'rog',
            label: 'rog',
            state: 'ok',
            at: 990,
            nproc: 16,
            load: [1, 0.5],
            memTotal: 32 * GIB,
            memAvailable: 16 * GIB,
            runs: [{}],
        },
        { id: 'mini', label: '', state: 'unreachable', error: 'ssh timed out', lastOkAt: 500 },
    ],
    tasks: [],
};

const connection = (body: unknown, status = 200): BrokerConnection => ({
    origin: 'https://factory.example',
    headers: () => ({}),
    fetch: () => Promise.resolve(new Response(JSON.stringify(body), { status })),
});

describe('the machines', () => {
    it('reads the broker machine and the remote ones from the Live snapshot', () => {
        const answer = readMachines(snapshot);
        expect(answer).toEqual({
            shown: true,
            at: 1_000,
            machines: [
                {
                    id: LOCAL_MACHINE_ID,
                    label: null,
                    state: 'ok',
                    load5: 2.8,
                    cores: 32,
                    memoryUsed: 0.25,
                    gatesRunning: 1,
                    gatesQueued: 2,
                    readAt: 1_000,
                },
                {
                    id: 'rog',
                    label: 'rog',
                    state: 'ok',
                    load5: 0.5,
                    cores: 16,
                    memoryUsed: 0.5,
                    gatesRunning: 1,
                    gatesQueued: null,
                    readAt: 990,
                },
                {
                    id: 'mini',
                    label: null,
                    state: 'unreachable',
                    load5: null,
                    cores: null,
                    memoryUsed: null,
                    gatesRunning: null,
                    gatesQueued: null,
                    readAt: 500,
                },
            ],
        });
    });

    it('takes a one-value load and missing memory as what they are', () => {
        const answer = readMachines({ at: 1, host: { load: [4] } });
        expect(answer.shown && answer.machines[0]).toMatchObject({ load5: 4, memoryUsed: null, cores: null });
    });

    it('says Live is not shown when the broker answers 404, and fails on anything else', async () => {
        expect(await loadMachines(connection({ error: 'live view is not shown' }, 404))).toEqual({ shown: false });
        await expect(loadMachines(connection({ error: 'boom' }, 500))).rejects.toThrow('boom');
    });

    it("reads the plugin's Live board: every linked machine by its name, stale ones out of reach", () => {
        const board = {
            now: 5_000,
            staleMs: 120_000,
            machines: [
                {
                    host: 'beastie',
                    at: 4_000,
                    receivedAt: 4_100,
                    load: { one: 9, five: 12.5, cores: 32, budget: 24 },
                    slots: [
                        { name: 'socio', running: 1, loadWait: 1, queued: 2 },
                        { name: 'plugins', running: 0, loadWait: 0, queued: 1 },
                    ],
                    sessions: [],
                    gates: [],
                    dropped: 0,
                    ageMs: 1_000,
                    stale: false,
                },
                {
                    host: 'rog',
                    at: 100,
                    load: { one: 2, five: 3, cores: 8, budget: null },
                    slots: [{ name: 'socio', running: 1, loadWait: 0, queued: 0 }],
                    ageMs: 4_900,
                    stale: true,
                },
            ],
        };
        expect(readMachines(board)).toEqual({
            shown: true,
            at: 5_000,
            machines: [
                {
                    id: 'beastie',
                    label: 'beastie',
                    state: 'ok',
                    load5: 12.5,
                    cores: 32,
                    memoryUsed: null,
                    gatesRunning: 2,
                    gatesQueued: 3,
                    readAt: 4_000,
                },
                {
                    id: 'rog',
                    label: 'rog',
                    state: 'unreachable',
                    load5: null,
                    cores: null,
                    memoryUsed: null,
                    gatesRunning: null,
                    gatesQueued: null,
                    readAt: 100,
                },
            ],
        });
        expect(readMachines({ now: 5_000, staleMs: 120_000, machines: [] })).toEqual({
            shown: true,
            at: 5_000,
            machines: [],
        });
        // A one-value load, and a machine that reports no gate slots: none sent, or an empty list.
        for (const slots of [undefined, []]) {
            expect(
                readMachines({ now: 1, machines: [{ host: 'mini', at: 1, load: { one: 4 }, slots, stale: false }] }),
            ).toMatchObject({
                machines: [{ load5: 4, gatesRunning: null, gatesQueued: null }],
            });
        }
        expect(() => readMachines({ machines: [] })).toThrow(/no time/);
        expect(() => readMachines({ now: 1, machines: [{ at: 1 }] })).toThrow(/no name/);
    });

    it("reads the plugin's board through the plugin connection, as the Machines screen does", async () => {
        const asked: string[] = [];
        const board = {
            now: 9_000,
            staleMs: 120_000,
            machines: [
                {
                    host: 'beastie',
                    at: 8_500,
                    load: { one: 3, five: 4, cores: 32, budget: 24 },
                    slots: [{ name: 'socio', running: 1, loadWait: 0, queued: 0 }],
                    stale: false,
                },
            ],
        };
        const scope = new AbortController();
        const via = createPluginConnection({
            session: {
                origin: () => 'https://factory.apps.example.test',
                forget: () => {},
                fetch: (path) => (
                    asked.push(path),
                    Promise.resolve(
                        new Response(JSON.stringify(board), {
                            status: 200,
                            headers: { 'content-type': 'application/json' },
                        }),
                    )
                ),
            },
            signal: scope.signal,
        });
        expect(await loadMachines(via)).toEqual({
            shown: true,
            at: 9_000,
            machines: [
                {
                    id: 'beastie',
                    label: 'beastie',
                    state: 'ok',
                    load5: 4,
                    cores: 32,
                    memoryUsed: null,
                    gatesRunning: 1,
                    gatesQueued: 0,
                    readAt: 8_500,
                },
            ],
        });
        expect(asked).toEqual(['/api/live']);
        scope.abort();
    });

    it('refuses a snapshot with no time', () => {
        expect(() => readMachines({ host: {} })).toThrow(TypeError);
    });
});
