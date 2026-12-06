import { expect, it } from 'vitest';

import {
    PLUGIN_QUERY_MAX_BYTES,
    parseHostToPlugin,
    parsePluginToHost,
} from '../packages/shared/src/plugins/plugins.js';

// The bridge's `query`, `result` and `error` messages (CB-452, step 15c).

const query = (patch: Record<string, unknown> = {}) => ({
    v: 1,
    source: 'socio-plugin',
    type: 'query',
    id: 'q-1_a',
    body: { kind: 'spec', spec: {} },
    ...patch,
});

it('takes a query with an id and an object body, and nothing else', () => {
    expect(parsePluginToHost(query())).toEqual(query());
    for (const id of ['', 'has space', 'x'.repeat(65), 'a/b', 7]) {
        expect(parsePluginToHost(query({ id }))).toBeUndefined();
    }
    for (const body of ['SELECT 1', null, [1], 3]) {
        expect(parsePluginToHost(query({ body }))).toBeUndefined();
    }
    expect(parsePluginToHost({ ...query(), extra: true })).toBeUndefined();
    expect(parsePluginToHost({ ...query(), source: 'socio-host' })).toBeUndefined();
});

it('refuses a query body over PLUGIN_QUERY_MAX_BYTES, counted in UTF-8 bytes', () => {
    const fits = 'x'.repeat(PLUGIN_QUERY_MAX_BYTES - 20);
    expect(parsePluginToHost(query({ body: { f: fits } }))).toBeDefined();
    // Each "é" is two bytes: under the limit in characters, over it in bytes.
    const wide = 'é'.repeat(PLUGIN_QUERY_MAX_BYTES / 2);
    expect(parsePluginToHost(query({ body: { f: wide } }))).toBeUndefined();
});

it('takes the host’s result and error with exactly their keys', () => {
    const result = { v: 1, source: 'socio-host', type: 'result', id: 'q1', result: { rows: [] } };
    expect(parseHostToPlugin(result)).toEqual(result);
    expect(parseHostToPlugin({ ...result, extra: 1 })).toBeUndefined();
    expect(parseHostToPlugin({ ...result, id: 'bad id' })).toBeUndefined();
    const error = {
        v: 1,
        source: 'socio-host',
        type: 'error',
        id: 'q1',
        status: 429,
        code: 'bridge.query_busy',
        error: 'Too many.',
    };
    expect(parseHostToPlugin(error)).toEqual(error);
    expect(parseHostToPlugin({ ...error, status: '429' })).toBeUndefined();
    const { code: _code, ...noCode } = error;
    expect(parseHostToPlugin(noCode)).toBeUndefined();
});
