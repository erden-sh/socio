// socio-95: the settings checks (@socio/shared/plugins/plugin-config) give
// each problem a stable code beside the English they always gave. Every
// code has en-US words, and those words are the English byte for byte, so
// en-US reads as before; the server sends the code as `reason` beside the
// unchanged `error`.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
    configValueProblem,
    PLUGIN_CONFIG_FIELD_PROBLEMS,
    PLUGIN_CONFIG_PROBLEMS,
    pluginConfigFieldProblem,
    type PluginConfigField,
    type PluginConfigProblemParams,
} from '@socio/shared/plugins/plugin-config';

import { parseManifest, readCatalog } from '../src/server/plugins/catalog.js';

import { cleanup, manifest, world } from './helpers/plugin-world.js';

afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const locales = join(import.meta.dirname, '../packages/i18n/locales/en-US');
const read = (ns: string) => JSON.parse(readFileSync(join(locales, `${ns}.json`), 'utf8')) as Record<string, unknown>;
const VALUE_WORDS = read('plugins.config') as Record<string, string>;
const FIELD_WORDS = (read('plugins.catalog') as { 'setting-problem': Record<string, string> })['setting-problem'];

/** A string with its `{{name}}` values placed, as i18next does for plain variables. */
const place = (text: string, params: PluginConfigProblemParams) =>
    text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
        expect(Object.hasOwn(params, name), name).toBe(true);
        return String(params[name]);
    });

const field = (patch: Partial<PluginConfigField> = {}): PluginConfigField => ({ description: 'A setting.', ...patch });

/** One value that gives each problem; together, every code the check can return. */
const VALUE_CASES: [PluginConfigField, string][] = [
    [field(), 'x'.repeat(2001)],
    [field({ required: true }), ''],
    [field({ type: 'boolean' }), 'yes'],
    [field({ type: 'number' }), '12abc'],
    [field({ type: 'integer' }), '3.5'],
    [field({ type: 'integer' }), 'abc'],
    [field({ type: 'number', min: 0, max: 10 }), '11'],
    [field({ type: 'number', min: -1.5, max: 10 }), '-2'],
    [field({ type: 'integer', min: 1 }), '0'],
    [field({ type: 'integer', max: 5 }), '6'],
    [field({ type: 'enum', options: ['pit', 'oauth'] }), 'other'],
    [field({ type: 'enum', options: ['A<b & *c_d*', 'two'] }), 'other'],
    [field({ type: 'cron' }), 'nightly'],
    [field({ type: 'url' }), 'ftp://example.com'],
    [field({ pattern: '[a-z]+' }), 'ABC'],
];

/** One manifest setting that gives each problem; together, every code the manifest check can return. */
const FIELD_CASES: Record<string, unknown>[] = [
    {},
    { description: 'x', default: 3 },
    { description: 'x', type: 'date' },
    { description: 'x', required: 'yes' },
    { description: 'x', type: 'enum', options: ['a', 'a'] },
    { description: 'x', options: ['a'] },
    { description: 'x', max: 1 },
    { description: 'x', type: 'number', min: '1' },
    { description: 'x', type: 'number', min: 5, max: 1 },
    { description: 'x', type: 'url', defaultFrom: 'requestHost' },
    { description: 'x', defaultFrom: 'siteOrigin' },
    { description: 'x', type: 'url', pattern: 'a' },
    { description: 'x', pattern: 'a'.repeat(501) },
    { description: 'x', pattern: '(' },
    { description: 'x', type: 'integer', min: 1, max: 5, default: '9' },
    { description: 'x', type: 'enum', options: ['a'], default: 'b' },
];

describe('setting problem codes (socio-95)', () => {
    it('gives every value code en-US words that are its English, byte for byte', () => {
        const seen = new Set<string>();
        for (const [one, value] of VALUE_CASES) {
            const problem = configValueProblem(one, value)!;
            expect(problem, value).toBeDefined();
            seen.add(problem.code);
            const words = VALUE_WORDS[problem.code];
            expect(words, `plugins.config:${problem.code} has no en-US words`).toBeTypeOf('string');
            expect(place(words!, problem.params)).toBe(problem.message);
        }
        // Every code is reached above, and the namespace holds no other key.
        expect([...seen].sort()).toEqual([...PLUGIN_CONFIG_PROBLEMS].sort());
        expect(Object.keys(VALUE_WORDS).sort()).toEqual([...PLUGIN_CONFIG_PROBLEMS].sort());
    });

    it('keeps the English it always gave', () => {
        expect(configValueProblem(field({ type: 'integer', min: 1, max: 5 }), '9')).toEqual({
            code: 'out-of-range',
            params: { min: 1, max: 5 },
            message: 'Use a number from 1 to 5.',
        });
        expect(configValueProblem(field({ type: 'enum', options: ['A<b & *c_d*', 'two'] }), 'x')?.message).toBe(
            'Choose one of: A<b & *c_d*, two.',
        );
        expect(configValueProblem(field({ required: true }), '')?.message).toBe('This setting is required.');
    });

    it('gives every manifest code en-US words that are its English, byte for byte', () => {
        const seen = new Set<string>();
        for (const entry of FIELD_CASES) {
            const problem = pluginConfigFieldProblem(entry)!;
            expect(problem, JSON.stringify(entry)).toBeDefined();
            seen.add(problem.code);
            const words = FIELD_WORDS[problem.code];
            expect(words, `plugins.catalog:setting-problem.${problem.code} has no en-US words`).toBeTypeOf('string');
            expect(place(words!, problem.params)).toBe(problem.message);
            if (problem.code === 'default-does-not-fit') {
                // The default's own problem, by code, for the page to translate.
                expect(problem.value?.message).toBe(problem.params.problem);
                expect(place(VALUE_WORDS[problem.value!.code]!, problem.value!.params)).toBe(problem.params.problem);
            }
        }
        expect([...seen].sort()).toEqual([...PLUGIN_CONFIG_FIELD_PROBLEMS].sort());
        expect(Object.keys(FIELD_WORDS).sort()).toEqual([...PLUGIN_CONFIG_FIELD_PROBLEMS].sort());
    });

    it('gives a catalog entry skipped for a setting its problem by code, and the same reason', () => {
        const dir = mkdtempSync(join(tmpdir(), 'cb-config-codes-'));
        const path = join(dir, 'catalog.json');
        const entry = (id: string, config: Record<string, unknown>) => ({ ...manifest(id), config });
        writeFileSync(
            path,
            JSON.stringify({
                plugins: [
                    entry('ranged', { LIMIT: { description: 'x', type: 'integer', min: 1, max: 5, default: '9' } }),
                    entry('long', {
                        ['K'.repeat(40)]: {
                            description: 'x',
                            type: 'enum',
                            options: ['a'.repeat(200), 'b'],
                            default: 'c',
                        },
                    }),
                ],
            }),
        );
        const { problems } = readCatalog([{ kind: 'file', path }], { socioVersion: '0.70.0' });
        expect(problems[0]).toEqual({
            catalog: path,
            entry: 1,
            id: 'ranged',
            kind: 'invalid',
            reason: `Entry 1 (ranged): ${path} config LIMIT: default does not fit: Use a number from 1 to 5.`,
            setting: {
                key: 'LIMIT',
                code: 'default-does-not-fit',
                params: { problem: 'Use a number from 1 to 5.' },
                value: { code: 'out-of-range', params: { min: 1, max: 5 } },
            },
        });
        // A reason cut to fit names less than the problem would: the page shows the reason alone.
        expect(problems[1]?.reason).toHaveLength(300);
        expect(problems[1]).not.toHaveProperty('setting');
    });

    it('refuses a save with the same English, and the problem by code beside it', async () => {
        const f = await world();
        (f.platform.plugins as unknown as { catalog: Map<string, unknown> }).catalog.set(
            'plain',
            parseManifest(
                {
                    ...manifest('plain'),
                    config: {
                        LIMIT: { description: 'Limit', type: 'integer', min: 1, max: 5 },
                        MODE: { description: 'Mode', type: 'enum', options: ['A<b & *c_d*', 'two'] },
                    },
                },
                'catalog',
            ),
        );
        const admin = await f.as('alice');
        expect((await admin('/plugins/plain/install', 'POST', {})).status).toBe(200);
        const ranged = await admin('/plugins/plain/config', 'PUT', { config: { LIMIT: '9' } });
        expect(ranged.status).toBe(400);
        expect(ranged.body).toEqual({
            error: 'LIMIT: Use a number from 1 to 5.',
            code: 'plugins.setting_invalid',
            params: { key: 'LIMIT', problem: 'Use a number from 1 to 5.', reason: 'out-of-range', min: 1, max: 5 },
        });
        const choice = await admin('/plugins/plain/config', 'PUT', { config: { MODE: 'x' } });
        expect(choice.body).toEqual({
            error: 'MODE: Choose one of: A<b & *c_d*, two.',
            code: 'plugins.setting_invalid',
            params: {
                key: 'MODE',
                problem: 'Choose one of: A<b & *c_d*, two.',
                reason: 'not-a-choice',
                options: 'A<b & *c_d*, two',
            },
        });
    });
});
