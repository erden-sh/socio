// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest';

import { PluginDatasetError, requestDataset } from '@socio/plugin-ui';
import { PLUGIN_DATASET_NEED_MAX } from '@socio/shared/plugins/plugins';

// The plugin side of `request-dataset` (CB-452, step 15f): `requestDataset`
// posts to the parent at its exact origin, one at a time, and settles only
// on that parent's answer with its own id.

const PARENT = 'https://workspace.example';
let posted: Array<{ message: { id: string; type: string; need?: string }; target: string }>;
let parent: { postMessage: (message: unknown, target: string) => void };

beforeEach(() => {
    posted = [];
    parent = {
        postMessage: (message, target) =>
            posted.push({ message: message as (typeof posted)[number]['message'], target }),
    };
    Object.defineProperty(window, 'parent', { value: parent, configurable: true });
    const meta = document.createElement('meta');
    meta.name = 'socio-parent';
    meta.content = PARENT;
    document.head.append(meta);
});

afterEach(() => {
    document.head.innerHTML = '';
    Reflect.deleteProperty(window, 'parent');
});

function fromHost(data: unknown, patch: { origin?: string; source?: unknown } = {}) {
    window.dispatchEvent(
        new MessageEvent('message', {
            data,
            origin: patch.origin ?? PARENT,
            source: (patch.source === undefined ? parent : patch.source) as Window,
        }),
    );
}
const picked = (id: string, name = 'Ledger') => ({
    v: 1,
    source: 'socio-host',
    type: 'dataset',
    id,
    dataset: { id: 'ds-1', name },
});
const refused = (id: string, code: string) => ({
    v: 1,
    source: 'socio-host',
    type: 'dataset-refused',
    id,
    code,
    error: 'No.',
});

it('posts one request to the parent’s origin and resolves on its own answer only', async () => {
    const asked = requestDataset({ need: 'Charts read it.' });
    expect(posted).toEqual([
        {
            message: {
                v: 1,
                source: 'socio-plugin',
                type: 'request-dataset',
                id: expect.any(String),
                need: 'Charts read it.',
            },
            target: PARENT,
        },
    ]);
    // One at a time: a second rejects without sending.
    await expect(requestDataset()).rejects.toMatchObject({ code: 'bridge.dataset_busy' });
    expect(posted).toHaveLength(1);
    const id = posted[0]!.message.id;
    fromHost(picked(id, 'Evil'), { origin: 'https://evil.example' });
    fromHost(picked(id, 'Evil'), { source: window });
    fromHost(picked('someone-else', 'Evil'));
    fromHost(picked(id));
    await expect(asked).resolves.toEqual({ id: 'ds-1', name: 'Ledger' });
});

it('resolves null on a cancel and rejects the bridge’s refusals', async () => {
    const canceled = requestDataset();
    fromHost(refused(posted.at(-1)!.message.id, 'bridge.dataset_canceled'));
    await expect(canceled).resolves.toBeNull();
    const cooled = requestDataset();
    fromHost(refused(posted.at(-1)!.message.id, 'bridge.dataset_cooldown'));
    const error = await cooled.catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(PluginDatasetError);
    expect(error).toMatchObject({ code: 'bridge.dataset_cooldown', message: 'No.' });
});

it('refuses an invalid need without sending, and stops waiting on abort', async () => {
    for (const need of ['x'.repeat(PLUGIN_DATASET_NEED_MAX + 1), 'two\nlines', '']) {
        await expect(requestDataset({ need })).rejects.toMatchObject({ code: 'bridge.dataset_need_invalid' });
    }
    expect(posted).toEqual([]);
    const controller = new AbortController();
    const asked = requestDataset({ signal: controller.signal });
    controller.abort();
    await expect(asked).rejects.toMatchObject({ code: 'bridge.dataset_failed' });
    // The next request may go.
    const next = requestDataset();
    expect(posted).toHaveLength(2);
    fromHost(picked(posted[1]!.message.id));
    await expect(next).resolves.toEqual({ id: 'ds-1', name: 'Ledger' });
});

it('rejects at once when the page isn’t embedded', async () => {
    document.head.innerHTML = '';
    await expect(requestDataset()).rejects.toMatchObject({ code: 'bridge.dataset_failed' });
    expect(posted).toEqual([]);
});
