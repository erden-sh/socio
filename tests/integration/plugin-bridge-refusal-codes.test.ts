import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { PLUGIN_QUERY_CODES } from '../../packages/shared/src/plugins/plugin-query.js';
import { PLUGIN_DATASET_BRIDGE_CODES, PLUGIN_QUERY_BRIDGE_CODES } from '../../packages/shared/src/plugins/plugins.js';

// The bridge's refusals reach the plugin as `error` (English) and `code`
// (+ `params`): the plugin words the code. None may go without one.

it('gives every refusal the bridge answers a code of its own, never English alone', () => {
    // PluginFrame's `refuse(...)` calls: the status and code come before the English.
    const frame = readFileSync(
        join(import.meta.dirname, '../../packages/client/src/modules/plugins/PluginFrame.tsx'),
        'utf8',
    );
    const calls = [...frame.matchAll(/\brefuse\(\s*(?:\d+,\s*)?([^,\s][^,]*),\s*(['`])/g)].map((match) => match[1]!);
    expect(calls.length).toBeGreaterThanOrEqual(5);
    for (const code of calls) {
        expect(code, 'a refusal with its English and no code').toMatch(/^(PLUGIN_[A-Z_]+_CODES\.\w+|outcome\.code)$/);
    }
    for (const codes of [PLUGIN_QUERY_BRIDGE_CODES, PLUGIN_DATASET_BRIDGE_CODES, PLUGIN_QUERY_CODES]) {
        for (const code of Object.values(codes)) {
            expect(code).toMatch(/^[a-z]+\.[a-z_]+$/);
        }
    }
});
