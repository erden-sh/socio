// The words for what a socio asks to do (`approvals.capabilities`): the web and the app say a
// request's capability by its id (`capabilityKey`), and fall back to the server's English label
// only for an id with no words (a plugin's, or a newer server's). So every capability the server
// can register has en-US words, and they are its label lowered at its start, byte for byte, as
// `approvalAsk` said it before: en-US reads as it did.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Context } from 'effect';
import { afterEach, expect, it } from 'vitest';

import { appsSettingsFromEnv } from '@socio/foundation/apps/settings';
import { createI18n } from '@socio/i18n';
import { APPROVAL_CAPABILITIES } from '@socio/shared/approvals';
import { CAPABILITY_WORDS, capabilityKey, capabilityWordsKey, lowerStart } from '@socio/shared/approvals-view';
import { APP_APPROVALS } from '@socio/shared/apps/app-types';
import { CODING_RUNTIME_CAPABILITIES, CODING_SESSION_CAPABILITIES } from '@socio/shared/coding/coding-sessions';
import { SOCIO_ACCESS_CAPABILITIES } from '@socio/shared/socio-access';

import { LegacyModuleContext } from '../src/server/composition/base.js';
import { REPO_EXTRACT_CAPABILITY, REPO_EXTRACT_STANDING_CAPABILITY } from '../src/server/gateway/extract.js';
import { metricsModule } from '../src/server/metrics/module.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

const EN = JSON.parse(
    readFileSync(join(import.meta.dirname, `../packages/i18n/locales/en-US/${CAPABILITY_WORDS}.json`), 'utf8'),
) as Record<string, string>;

/** Reserved in APPROVAL_CAPABILITIES for a feature that registers no handler yet, so no label to word. */
const RESERVED = new Set<string>([APPROVAL_CAPABILITIES.messageOwner]);

/** Every capability id the server's modules register (src/server: dataspace, schedules, apps, spaces, ...). */
const REGISTERED = [
    ...Object.values(APPROVAL_CAPABILITIES).filter((id) => !RESERVED.has(id)),
    ...Object.values(APP_APPROVALS),
    ...Object.values(CODING_SESSION_CAPABILITIES),
    ...Object.values(CODING_RUNTIME_CAPABILITIES),
    ...Object.values(SOCIO_ACCESS_CAPABILITIES),
    REPO_EXTRACT_CAPABILITY,
    REPO_EXTRACT_STANDING_CAPABILITY,
    // src/server/mcp/runtime.ts's own constant.
    'external.mcp',
];

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

it('words every capability id the server registers, each under a key of its own', () => {
    const missing = REGISTERED.filter((id) => EN[capabilityKey(id)] === undefined);
    expect(missing).toEqual([]);
    // No two ids share a key, and no key is left over from a capability that went.
    const keys = REGISTERED.map(capabilityKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(Object.keys(EN).sort()).toEqual([...keys].sort());
});

it('words every capability a running server lists as its label lowered at its start, byte for byte', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-capability-words-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { platform, edge, dispose } = await makeTestRuntime({
        config: {
            data: { userDataDir: join(dir, 'userdata'), apiUrl: 'http://app:4310' },
            // Mini apps on, so their capabilities register too.
            apps: appsSettingsFromEnv({}, 'http://localhost:4310')!,
        },
    });
    cleanup.push(dispose);
    // The metrics module registers its own as its routes are made, at start.
    metricsModule.routes!(Context.get(edge.services, LegacyModuleContext));
    const listed = platform.approvals.capabilities();
    // The server registers exactly the list above: a new registration (the dashboards', CB-452)
    // fails here until it has words.
    expect(listed.map((capability) => capability.id).sort()).toEqual([...REGISTERED].sort());
    for (const { id, label } of listed) {
        expect(EN[capabilityKey(id)], id).toBe(lowerStart(label));
    }
});

it('says a capability in en-US where a locale lacks its words, never a raw key', () => {
    // es-419 for the test only: one placeholder, never real Spanish (translations come from the app).
    const i18n = createI18n({
        locale: 'es-419',
        resources: {
            'en-US': { [CAPABILITY_WORDS]: EN },
            'es-419': { [CAPABILITY_WORDS]: { 'data-create-dataset': '[es-419] data-create-dataset' } },
        },
        namespaces: [CAPABILITY_WORDS],
    });
    expect(i18n.t(capabilityWordsKey('data.create_dataset'))).toBe('[es-419] data-create-dataset');
    expect(i18n.t(capabilityWordsKey('schedule.create'))).toBe('create a schedule');
    // An id with no words isn't there in any locale: the clients say the server's label instead.
    expect(i18n.exists(capabilityWordsKey('plugin.something_new'))).toBe(false);
});
