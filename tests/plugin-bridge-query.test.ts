import { expect, it } from 'vitest';

import { pluginUpdateAdditionLabel, pluginUpdateDiff } from '../packages/shared/src/plugins/plugin-update.js';
import {
    PLUGIN_DATASET_NEED_MAX,
    PLUGIN_QUERY_MAX_BYTES,
    type PluginManifest,
    parseHostToPlugin,
    parsePluginToHost,
    pluginDatasetNeedOk,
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

it('carries the route’s params to the plugin, so it can word the code itself', () => {
    const error = {
        v: 1,
        source: 'socio-host',
        type: 'error',
        id: 'q1',
        status: 409,
        code: 'dashboards.draft_limit',
        error: 'Too many drafts.',
        params: { max: 3 },
    };
    expect(parseHostToPlugin(error)).toEqual(error);
    expect(parseHostToPlugin({ ...error, params: { max: { deep: 1 } } })).toBeUndefined();
    expect(parseHostToPlugin({ ...error, params: 'max' })).toBeUndefined();
});

it('flags an update that adds bridge.query for the admin to acknowledge', () => {
    const base = {
        id: 'charts',
        name: 'Charts',
        version: '1.0.0',
        description: 'Charts.',
        display: 'embed',
    } as unknown as PluginManifest;
    const next = { ...base, version: '2.0.0', bridge: { query: true } } as PluginManifest;
    const additions = (from: PluginManifest, to: PluginManifest) => pluginUpdateDiff(from, to, {}).additions;
    expect(additions(base, next)).toEqual([{ key: 'bridge.query', kind: 'bridge-query' }]);
    expect(pluginUpdateAdditionLabel(additions(base, next)[0]!)).toBe(
        'Its page can read workspace data as the person viewing it',
    );
    // Already declared, or dropped: nothing to acknowledge.
    expect(additions({ ...base, bridge: { query: true } } as PluginManifest, next)).toEqual([]);
    expect(additions(next, base)).toEqual([]);
});

// The bridge's `request-dataset`, `dataset` and `dataset-refused` messages (CB-452, step 15f).

const ask = (patch: Record<string, unknown> = {}) => ({
    v: 1,
    source: 'socio-plugin',
    type: 'request-dataset',
    id: 'd-1',
    ...patch,
});

it('takes a request-dataset with an id and an optional plain-text need, and nothing else', () => {
    expect(parsePluginToHost(ask())).toEqual(ask());
    expect(parsePluginToHost(ask({ need: 'Charts read the dataset you pick.' }))).toEqual(
        ask({ need: 'Charts read the dataset you pick.' }),
    );
    for (const id of ['', 'has space', 'x'.repeat(65), 7]) {
        expect(parsePluginToHost(ask({ id }))).toBeUndefined();
    }
    expect(parsePluginToHost({ ...ask(), extra: true })).toBeUndefined();
    const { id: _id, ...noId } = ask();
    expect(parsePluginToHost(noId)).toBeUndefined();
});

it('caps the need at PLUGIN_DATASET_NEED_MAX characters of one plain line', () => {
    expect(parsePluginToHost(ask({ need: 'é'.repeat(PLUGIN_DATASET_NEED_MAX) }))).toBeDefined();
    expect(parsePluginToHost(ask({ need: 'x'.repeat(PLUGIN_DATASET_NEED_MAX + 1) }))).toBeUndefined();
    // A line break, a control character or a bidirectional override could pass for the workspace's own words.
    for (const need of ['', '   ', 'two\nlines', 'tab\there', 'evil‮txt.exe', 'iso⁦late', 7, null, ['a']]) {
        expect(pluginDatasetNeedOk(need)).toBe(false);
        expect(parsePluginToHost(ask({ need }))).toBeUndefined();
    }
    expect(pluginDatasetNeedOk('<b>bold</b> & more')).toBe(true);
});

it('takes the host’s dataset and dataset-refused with exactly their keys', () => {
    const picked = { v: 1, source: 'socio-host', type: 'dataset', id: 'd1', dataset: { id: 'ds-1', name: 'Ledger' } };
    expect(parseHostToPlugin(picked)).toEqual(picked);
    expect(parseHostToPlugin({ ...picked, extra: 1 })).toBeUndefined();
    expect(parseHostToPlugin({ ...picked, dataset: { id: 'ds-1' } })).toBeUndefined();
    expect(parseHostToPlugin({ ...picked, dataset: { id: '', name: 'x' } })).toBeUndefined();
    expect(parseHostToPlugin({ ...picked, dataset: { id: 'ds-1', name: 'x', owner: 'a' } })).toBeUndefined();
    const refused = {
        v: 1,
        source: 'socio-host',
        type: 'dataset-refused',
        id: 'd1',
        code: 'bridge.dataset_canceled',
        error: 'No.',
    };
    expect(parseHostToPlugin(refused)).toEqual(refused);
    expect(parseHostToPlugin({ ...refused, status: 0 })).toBeUndefined();
    expect(parseHostToPlugin({ ...refused, id: 'bad id' })).toBeUndefined();
});
