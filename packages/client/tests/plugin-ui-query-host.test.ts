// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { PluginQueryError, queryHost } from '@socio/plugin-ui';
import { PLUGIN_QUERY_MAX_BYTES, PLUGIN_QUERY_MAX_IN_FLIGHT } from '@socio/shared/plugins/plugins';

// The plugin side of `query` (CB-452, step 15c): `queryHost` posts to the
// parent at its exact origin, and settles only on that parent's answer
// with its own id.

const PARENT = 'https://workspace.example';
let posted: Array<{ message: { id: string; type: string; body: unknown }; target: string }>;
let parent: { postMessage: (message: unknown, target: string) => void };

beforeEach(() => {
    posted = [];
    parent = {
        postMessage: (message, target) =>
            posted.push({ message: message as { id: string; type: string; body: unknown }, target }),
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
    vi.useRealTimers();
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
const result = (id: string, value: unknown) => ({ v: 1, source: 'socio-host', type: 'result', id, result: value });

it('posts the query to the parent’s origin and resolves on its own answer only', async () => {
    const body = { kind: 'spec', spec: { source: { dataset: 'd1' } } };
    const first = queryHost(body);
    const second = queryHost(body);
    expect(posted.map(({ target }) => target)).toEqual([PARENT, PARENT]);
    expect(posted[0]!.message).toMatchObject({ v: 1, source: 'socio-plugin', type: 'query', body });
    const [a, b] = posted.map(({ message }) => message.id);
    expect(a).not.toBe(b);
    // Another origin, another window, an unknown id: ignored.
    fromHost(result(a!, 'evil'), { origin: 'https://evil.example' });
    fromHost(result(a!, 'evil'), { source: window });
    fromHost(result('someone-else', 'evil'));
    fromHost(result(b!, 'second'));
    fromHost(result(a!, 'first'));
    // A second answer for a settled id changes nothing.
    fromHost(result(a!, 'again'));
    await expect(first).resolves.toBe('first');
    await expect(second).resolves.toBe('second');
});

it('rejects with the host’s refusal', async () => {
    const asked = queryHost({ kind: 'spec' });
    const id = posted[0]!.message.id;
    fromHost({
        v: 1,
        source: 'socio-host',
        type: 'error',
        id,
        status: 404,
        code: 'dataspace.dataset_not_found',
        error: 'Dataset not found.',
    });
    const error = await asked.catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(PluginQueryError);
    expect(error).toMatchObject({ status: 404, code: 'dataspace.dataset_not_found', message: 'Dataset not found.' });
});

it('refuses a body over the limit without sending it, and times out', async () => {
    await expect(queryHost({ filler: 'x'.repeat(PLUGIN_QUERY_MAX_BYTES) })).rejects.toMatchObject({
        code: 'bridge.query_too_large',
    });
    expect(posted).toEqual([]);
    vi.useFakeTimers();
    const asked = queryHost({ kind: 'spec' }, { timeoutMs: 1000 });
    vi.advanceTimersByTime(1000);
    await expect(asked).rejects.toMatchObject({ code: 'bridge.query_timeout' });
});

it('rejects at once when the page isn’t embedded', async () => {
    document.head.innerHTML = '';
    await expect(queryHost({ kind: 'spec' })).rejects.toMatchObject({ code: 'bridge.query_failed' });
    expect(posted).toEqual([]);
});

it('keeps at most PLUGIN_QUERY_MAX_IN_FLIGHT waiting, and takes another as one settles', async () => {
    const asked = Array.from({ length: PLUGIN_QUERY_MAX_IN_FLIGHT }, () => queryHost({ kind: 'spec' }));
    await expect(queryHost({ kind: 'spec' })).rejects.toMatchObject({ code: 'bridge.query_busy' });
    expect(posted).toHaveLength(PLUGIN_QUERY_MAX_IN_FLIGHT);
    for (const { message } of posted) {
        fromHost(result(message.id, 'done'));
    }
    await Promise.all(asked);
    const again = queryHost({ kind: 'spec' });
    expect(posted).toHaveLength(PLUGIN_QUERY_MAX_IN_FLIGHT + 1);
    fromHost(result(posted.at(-1)!.message.id, 'again'));
    await expect(again).resolves.toBe('again');
});
