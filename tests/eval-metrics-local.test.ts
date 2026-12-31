// What the metrics eval's runner refuses before it starts anything or asks anyone: no network.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, expect, it } from 'vitest';

const there = mkdtempSync(join(tmpdir(), 'metric-eval-out-'));
afterAll(() => rmSync(there, { recursive: true, force: true }));

const MODEL = {
    OPENAI_BASE_URL: 'http://model.invalid/v1',
    OPENAI_MODEL: 'made-up',
    MODEL_CONTEXT_WINDOW: '200000',
};
const { MODEL_CONTEXT_WINDOW: _, ...windowless } = MODEL;

it.each([
    ['a model on another machine that nobody named', [], MODEL, 'name it with --allow-host'],
    ['another machine than the one named', ['--allow-host', 'other.invalid'], MODEL, 'the model is on model.invalid'],
    [
        'a name that only starts like this machine',
        [],
        { ...MODEL, OPENAI_BASE_URL: 'http://localhost.invalid/v1' },
        'name it with --allow-host',
    ],
    [
        'no context window, which would cut the prompts',
        ['--allow-host', 'model.invalid'],
        windowless,
        'set OPENAI_BASE_URL',
    ],
    ['no model at all', [], {}, 'or use --stand-in'],
    ['a stand-in there isn’t', ['--stand-in', 'perfect'], {}, '--stand-in is one of'],
    ['a folder that is there already', ['--stand-in', 'right', '--out', there], {}, 'takes a new folder'],
    ['no limit that is a number', ['--stand-in', 'right', '--most-tokens', 'many'], {}, 'whole numbers'],
    ['a pause that isn’t one', ['--stand-in', 'right', '--pause=-1'], {}, 'are seconds'],
])('refuses %s', (_name, args, env, why) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, ['scripts/eval-metrics/local.mjs', ...args], {
        env: { PATH: process.env.PATH, ...env },
        encoding: 'utf8',
        timeout: 20_000,
    });
    expect(stderr).toContain(why);
    // It prints its settings before it starts anything.
    expect([status, stdout]).toEqual([2, '']);
});
