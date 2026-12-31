// What the metrics eval's runner refuses before it starts anything or asks anyone: no network.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, expect, it, vi } from 'vitest';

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
    ['an empty pause, which would be none', ['--stand-in', 'right', '--pause', ' '], {}, 'are seconds'],
    [
        'a wait without an end, which would be none',
        ['--stand-in', 'right', '--slowest-start', 'Infinity'],
        {},
        'are seconds',
    ],
    ['a pause too long for a timer, which would be none', ['--stand-in', 'right', '--pause', '9999999'], {}, 'at most'],
    [
        'a context window of spaces',
        ['--allow-host', 'model.invalid'],
        { ...MODEL, MODEL_CONTEXT_WINDOW: ' ' },
        'set OPENAI_BASE_URL',
    ],
    [
        'a context window that is no number',
        ['--allow-host', 'model.invalid'],
        { ...MODEL, MODEL_CONTEXT_WINDOW: '200k' },
        'whole number',
    ],
    ['a folder in one that isn’t there', ['--stand-in', 'right', '--out', join(there, 'no', 'where')], {}, '--out: '],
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

it('leaves nothing behind when it is interrupted', async () => {
    const folder = mkdtempSync(join(there, 'tmp-'));
    const child = spawn(process.execPath, ['scripts/eval-metrics/local.mjs', '--stand-in', 'right'], {
        env: { PATH: process.env.PATH, TMPDIR: folder },
        stdio: 'ignore',
    });
    const ended = new Promise((done) => child.once('exit', done));
    const its = () => readdirSync(folder).filter((name) => name.startsWith('metric-eval-'));
    try {
        await vi.waitFor(() => expect(its()).toHaveLength(1), { timeout: 15_000 });
        child.kill('SIGTERM');
        // It waits for what it started to end before it does.
        expect(await ended).toBe(130);
        expect(its()).toEqual([]);
    } finally {
        child.kill('SIGKILL');
    }
}, 40_000);
