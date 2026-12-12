import { describe, expect, it } from 'vitest';

import { LOCAL_MACHINE_ID, loadMachines, readMachines } from '../../src/net/factory/machines';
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

    it('refuses a snapshot with no time', () => {
        expect(() => readMachines({ host: {} })).toThrow(TypeError);
    });
});
