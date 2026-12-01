import { spawnSync } from 'node:child_process';
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
    activePreviews,
    buildImageFrom,
    buildMounts,
    dockerEnvFile,
    pnpmSpec,
    removalOutcome,
    toolsKey,
    formatAge,
    loadSettings,
    makeRecord,
    modelEnvProblems,
    parseArgs,
    parseDuration,
    parseEnvFile,
    parsePortRange,
    pickPort,
    previewName,
    previewOrigins,
    publicUrlFor,
    readRecord,
    readRecords,
    recordsDir,
    removeRecord,
    selectPrunable,
    slug,
    stateDir,
    targetName,
    UsageError,
    writeRecord,
    type PreviewRecord,
} from '../scripts/preview/lib.mjs';

// `pnpm preview` (scripts/preview/preview.mjs): the parts that need no
// Docker, git or network, and the command itself against a stand-in
// `docker` on PATH. The real thing was tried by hand on Linux; CI doesn't
// run Docker for it.

const HOUR = 3_600_000;

describe('parseArgs', () => {
    it('reads up with a PR, a ref, the working tree or nothing', () => {
        expect(parseArgs(['up', '--pr', '77'])).toEqual({ command: 'up', target: { pr: 77 }, options: { pr: '77' } });
        expect(parseArgs(['up', '--pr=12']).target).toEqual({ pr: 12 });
        expect(parseArgs(['up', '--ref', 'feat/rooms']).target).toEqual({ ref: 'feat/rooms' });
        expect(parseArgs(['up', '.']).target).toEqual({ local: true });
        expect(parseArgs(['up']).target).toEqual({ local: true });
    });

    it('takes up’s options, with values or as flags', () => {
        const parsed = parseArgs([
            'up',
            '--pr',
            '5',
            '--model-env',
            '/srv/model.env',
            '--public-url',
            'https://preview-pr-5.example.com',
            '--no-seed',
        ]);
        expect(parsed.options).toEqual({
            pr: '5',
            'model-env': '/srv/model.env',
            'public-url': 'https://preview-pr-5.example.com',
            'no-seed': true,
        });
    });

    it('refuses more than one source, bad PR numbers and odd refs', () => {
        expect(() => parseArgs(['up', '--pr', '7', '.'])).toThrow(UsageError);
        expect(() => parseArgs(['up', '--pr', '7', '--ref', 'main'])).toThrow(/one thing/);
        expect(() => parseArgs(['up', '--pr', 'seven'])).toThrow(/pull request number/);
        expect(() => parseArgs(['up', '--pr', '0'])).toThrow(UsageError);
        expect(() => parseArgs(['up', '--ref', '--upload-pack=x'])).toThrow(UsageError);
        expect(() => parseArgs(['up', '--ref', 'a..b'])).toThrow(/isn't a git ref/);
        expect(() => parseArgs(['up', 'main'])).toThrow(/not "main"/);
        expect(() => parseArgs(['up', '--pr'])).toThrow(/needs a value/);
    });

    it('names a preview by name or PR number for the other commands', () => {
        expect(parseArgs(['down', '77'])).toEqual({ command: 'down', target: 'pr-77', options: {} });
        expect(parseArgs(['update', 'feat-rooms']).target).toBe('feat-rooms');
        expect(parseArgs(['logs', '77', '-f', '--tail', '50'])).toEqual({
            command: 'logs',
            target: 'pr-77',
            options: { follow: true, tail: '50' },
        });
        expect(() => parseArgs(['down'])).toThrow(/one preview/);
        expect(() => parseArgs(['down', 'Bad_Name'])).toThrow(/can't name a preview/);
        expect(() => parseArgs(['logs', '7', '--tail', 'all'])).toThrow(/number of lines/);
    });

    it('refuses unknown commands and options another command owns', () => {
        expect(() => parseArgs(['start'])).toThrow(/Unknown command/);
        expect(() => parseArgs(['ls', '--pr', '7'])).toThrow(/no option --pr/);
        expect(() => parseArgs(['ls', '--json=yes'])).toThrow(/takes no value/);
        expect(() => parseArgs(['prune', '--ttl', 'soon'])).toThrow(/isn't a duration/);
        expect(parseArgs(['prune', '--ttl', '24h', '--dry-run']).options).toEqual({ ttl: '24h', 'dry-run': true });
        expect(parseArgs([]).command).toBe('help');
        expect(parseArgs(['up', '--help']).command).toBe('help');
    });
});

describe('names', () => {
    it('names PRs, refs and the working tree', () => {
        expect(previewName({ pr: 77 })).toBe('pr-77');
        expect(previewName({ ref: 'feat/Rooms_v2' })).toBe('feat-rooms-v2');
        expect(previewName({ ref: 'origin/fix/x' })).toBe('fix-x');
        expect(previewName({ local: true }, { branch: 'feat/i18n' })).toBe('local-feat-i18n');
        expect(previewName({ pr: 3 }, { name: 'demo' })).toBe('demo');
        expect(() => previewName({ pr: 3 }, { name: '-x' })).toThrow(UsageError);
    });

    it('keeps names short enough for a host name label', () => {
        const name = slug('feature/'.repeat(20));
        expect(name.length).toBeLessThanOrEqual(40);
        expect(name).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
        expect(`preview-${name}`.length).toBeLessThanOrEqual(63);
        expect(slug('***')).toBe('preview');
        expect(targetName('0012')).toBe('pr-12');
    });
});

describe('durations, ports and ages', () => {
    it('parses durations', () => {
        expect(parseDuration('72h')).toBe(72 * HOUR);
        expect(parseDuration('3d')).toBe(72 * HOUR);
        expect(parseDuration('90m')).toBe(90 * 60_000);
        expect(parseDuration('12')).toBe(12 * HOUR);
        expect(() => parseDuration('0h')).toThrow(UsageError);
        expect(() => parseDuration('1w')).toThrow(UsageError);
    });

    it('parses port ranges', () => {
        expect(parsePortRange('47100-47199')).toEqual([47100, 47199]);
        expect(parsePortRange('47100')).toEqual([47100, 47100]);
        expect(() => parsePortRange('80-90')).toThrow(UsageError);
        expect(() => parsePortRange('5000-4000')).toThrow(UsageError);
        expect(() => parsePortRange('47100-70000')).toThrow(UsageError);
    });

    it('picks the first port no preview holds and the host has free', async () => {
        expect(await pickPort([47100, 47110], [])).toBe(47100);
        expect(await pickPort([47100, 47110], [47100, 47101])).toBe(47102);
        const busy = new Set([47102, 47103]);
        expect(await pickPort([47100, 47110], [47100, 47101], async (port) => !busy.has(port))).toBe(47104);
        expect(await pickPort([47100, 47101], [47100, 47101])).toBeUndefined();
    });

    it('formats ages', () => {
        expect(formatAge(5 * 60_000)).toBe('5m');
        expect(formatAge(5 * HOUR + 12 * 60_000)).toBe('5h 12m');
        expect(formatAge(76 * HOUR)).toBe('3d 4h');
        expect(formatAge(48 * HOUR)).toBe('2d');
    });
});

describe('settings', () => {
    it('has defaults for every setting', () => {
        const settings = loadSettings({}, {}, 8);
        expect(settings).toMatchObject({
            ports: [47100, 47199],
            max: 4,
            ttlMs: 72 * HOUR,
            maxLoad: 8,
            bind: '127.0.0.1',
            host: 'localhost',
            publicUrl: undefined,
            remote: 'origin',
        });
    });

    it('lets the environment win over the settings file', () => {
        const file = parseEnvFile(
            '# previews on this host\nSOCIO_PREVIEW_MAX=2\nexport SOCIO_PREVIEW_HOST="devbox"\nSOCIO_PREVIEW_PORTS=48000-48010\n',
        );
        const settings = loadSettings({ SOCIO_PREVIEW_MAX: '3' }, file);
        expect(settings.max).toBe(3);
        expect(settings.host).toBe('devbox');
        expect(settings.ports).toEqual([48000, 48010]);
    });

    it('refuses bad numbers and a public URL pattern without {name}', () => {
        expect(() => loadSettings({ SOCIO_PREVIEW_MAX: 'lots' })).toThrow(/SOCIO_PREVIEW_MAX/);
        expect(() => loadSettings({ SOCIO_PREVIEW_PUBLIC_URL: 'https://preview.example.com' })).toThrow(/\{name\}/);
    });

    it('keeps state under XDG_STATE_HOME or ~/.local/state, unless told otherwise', () => {
        expect(stateDir({}, '/home/ada')).toBe('/home/ada/.local/state/socio-previews');
        expect(stateDir({ XDG_STATE_HOME: '/xdg' }, '/home/ada')).toBe('/xdg/socio-previews');
        expect(stateDir({ SOCIO_PREVIEW_STATE: '/srv/previews' }, '/home/ada')).toBe('/srv/previews');
    });

    it('reads env files without ever quoting a line', () => {
        expect(parseEnvFile('A=1\n\nB=\'two words\'\nC="x=y"\n')).toEqual({ A: '1', B: 'two words', C: 'x=y' });
        let message = '';
        try {
            parseEnvFile('GOOD=1\nsk-not-a-pair\n');
        } catch (error) {
            message = (error as Error).message;
        }
        expect(message).toBe("Line 2 isn't KEY=VALUE.");
    });

    it('accepts model settings and refuses keys the preview sets itself', () => {
        expect(modelEnvProblems({ OPENAI_API_KEY: 'x', OPENAI_MODEL: 'm' })).toEqual([]);
        expect(modelEnvProblems({ APP_ORIGIN: 'x' })).toHaveLength(1);
        expect(modelEnvProblems({ OPENAI_API_KEY_FILE: '/run/secrets/k' })).toHaveLength(1);
        expect(modelEnvProblems({ SESSION_SECRET: 'x', DATABASE_PATH: 'y' })).toHaveLength(2);
        expect(modelEnvProblems({})).toEqual(['The file sets nothing.']);
    });
});

describe('URLs', () => {
    it('makes the public URL from the pattern', () => {
        expect(publicUrlFor('https://preview-{name}.example.com', 'pr-77')).toBe('https://preview-pr-77.example.com');
        expect(publicUrlFor(undefined, 'pr-77')).toBeUndefined();
    });

    it('makes the public URL, when there is one, the only APP_ORIGIN', () => {
        expect(previewOrigins({ host: 'localhost', port: 47100 })).toEqual({
            url: 'http://localhost:47100',
            local: 'http://localhost:47100',
            appOrigin: 'http://localhost:47100',
        });
        expect(previewOrigins({ host: 'devbox', port: 47101, publicUrl: 'https://preview-pr-7.example.com/' })).toEqual(
            {
                url: 'https://preview-pr-7.example.com',
                local: 'http://devbox:47101',
                appOrigin: 'https://preview-pr-7.example.com',
            },
        );
    });

    it('takes the Node image from the Dockerfile’s build stage', () => {
        const image = buildImageFrom(readFileSync(join(import.meta.dirname, '..', 'Dockerfile'), 'utf8'));
        expect(image).toMatch(/^node:[\d.]+-bookworm-slim@sha256:[0-9a-f]{64}$/);
        expect(() => buildImageFrom('FROM node:26 AS runtime\n')).toThrow(/AS build/);
    });
});

describe('records', () => {
    let state = '';
    afterEach(() => {
        if (state) {
            rmSync(state, { recursive: true, force: true });
            state = '';
        }
    });
    const fresh = () => (state = mkdtempSync(join(tmpdir(), 'preview-records-')));

    const record = (fields: Partial<PreviewRecord> = {}): PreviewRecord =>
        makeRecord({
            name: 'pr-77',
            ref: 'feat/rooms',
            sha: 'a'.repeat(40),
            port: 47100,
            url: 'http://localhost:47100',
            created: '2026-11-01T10:00:00.000Z',
            pr: 77,
            ...fields,
        });

    it('starts with the fields a router reads, in order, and holds no secrets', () => {
        const made = record({ image: 'node:x', pr: undefined as unknown as null });
        expect(Object.keys(made).slice(0, 7)).toEqual(['name', 'ref', 'sha', 'port', 'url', 'created', 'pr']);
        expect(made.pr).toBeNull();
        expect(() => record({ port: 'x' as unknown as number })).toThrow(/valid preview record/);
        expect(() => record({ name: 'No Spaces' })).toThrow(/valid preview record/);
    });

    it('writes, reads and removes records', () => {
        fresh();
        expect(readRecords(state)).toEqual([]);
        const path = writeRecord(state, record());
        writeRecord(state, record({ name: 'feat-x', port: 47101, pr: null }));
        expect(statSync(path).mode & 0o777).toBe(0o644);
        expect(readRecords(state).map((entry) => entry.name)).toEqual(['feat-x', 'pr-77']);
        expect(readRecord(state, 'pr-77')?.port).toBe(47100);
        removeRecord(state, 'pr-77');
        expect(readRecord(state, 'pr-77')).toBeUndefined();
        expect(readRecords(state).map((entry) => entry.name)).toEqual(['feat-x']);
    });

    it('skips broken or misnamed files and says so', () => {
        fresh();
        writeRecord(state, record());
        writeFileSync(join(recordsDir(state), 'junk.json'), '{');
        writeFileSync(join(recordsDir(state), 'other.json'), JSON.stringify(record()));
        const warnings: string[] = [];
        expect(readRecords(state, (line) => warnings.push(line)).map((entry) => entry.name)).toEqual(['pr-77']);
        expect(warnings).toHaveLength(2);
    });
});

describe('selectPrunable', () => {
    const now = Date.parse('2026-12-01T12:00:00Z');
    const at = (hoursAgo: number) => new Date(now - hoursAgo * HOUR).toISOString();
    const base = { ref: 'x', sha: 'b'.repeat(40), port: 47100, url: 'http://localhost:47100' };
    const records: PreviewRecord[] = [
        { ...base, name: 'pr-1', created: at(1), pr: 1 },
        { ...base, name: 'pr-2', created: at(1), pr: 2 },
        { ...base, name: 'pr-3', created: at(100), pr: 3 },
        { ...base, name: 'feat-old', created: at(73), pr: null },
        { ...base, name: 'feat-new', created: at(71), pr: null },
        { ...base, name: 'pr-4', created: at(2), pr: 4 },
    ];

    it('picks previews past the TTL and those whose PR is merged or closed', () => {
        const prStates = new Map([
            [1, 'MERGED'],
            [2, 'OPEN'],
            [3, 'OPEN'],
            [4, 'CLOSED'],
        ]);
        const chosen = selectPrunable(records, { now, ttlMs: 72 * HOUR, prStates });
        expect(chosen.map(({ record, reason }) => [record.name, reason])).toEqual([
            ['pr-1', 'PR #1 is merged'],
            ['pr-3', 'older than 3d'],
            ['feat-old', 'older than 3d'],
            ['pr-4', 'PR #4 is closed'],
        ]);
    });

    it('goes by age alone without PR states', () => {
        const chosen = selectPrunable(records, { now, ttlMs: 72 * HOUR });
        expect(chosen.map(({ record }) => record.name)).toEqual(['pr-3', 'feat-old']);
        expect(selectPrunable(records, { now, ttlMs: 0.5 * HOUR })).toHaveLength(records.length);
    });
});

describe('build isolation', () => {
    const mounts = buildMounts({
        src: '/w/pr-7/build-1/src',
        app: '/w/pr-7/build-1/app',
        tmp: '/w/pr-7/build-1/tmp',
        store: '/w/pr-7/pnpm-store',
        tools: '/w/tools/abc',
        script: '/repo/scripts/preview/build-in-container.sh',
    });
    const volumes = mounts.filter((_, index) => mounts[index - 1] === '-v');

    it('mounts the tools, the source and the script read-only', () => {
        expect(volumes).toContain('/w/tools/abc:/work/tools:ro');
        expect(volumes).toContain('/w/pr-7/build-1/src:/work/src:ro');
        expect(volumes).toContain('/repo/scripts/preview/build-in-container.sh:/work/build.sh:ro');
    });

    it('writes only to the preview’s own folders', () => {
        const writable = volumes.filter((volume) => !volume.endsWith(':ro'));
        expect(writable).toEqual([
            '/w/pr-7/build-1/app:/work/app',
            '/w/pr-7/build-1/tmp:/work/tmp',
            '/w/pr-7/pnpm-store:/work/store',
        ]);
        expect(writable.every((volume) => volume.startsWith('/w/pr-7/'))).toBe(true);
    });

    it('runs no install of build tools inside the build, and uses no shared cache', () => {
        const script = readFileSync(
            join(import.meta.dirname, '..', 'scripts', 'preview', 'build-in-container.sh'),
            'utf8',
        );
        const code = script
            .split('\n')
            .filter((line) => !line.trim().startsWith('#'))
            .join('\n');
        expect(code).not.toMatch(/npm install -g|corepack (enable|install)|\/work\/cache/);
        expect(code).toMatch(/--store-dir \/work\/store/);
        expect(code).toMatch(/PATH="\/work\/tools\/bin:/);
    });

    it('takes pnpm from packageManager, strictly', () => {
        const spec = `pnpm@10.15.0+sha512.${'a1'.repeat(64)}`;
        expect(pnpmSpec(JSON.stringify({ packageManager: spec }))).toEqual({ spec, version: '10.15.0' });
        expect(pnpmSpec(JSON.stringify({ packageManager: 'pnpm@9.1.0' })).version).toBe('9.1.0');
        for (const bad of [
            'npm@10.0.0',
            'pnpm@latest',
            'pnpm@10.0.0; rm -rf /',
            'pnpm@10.0.0+sha512.$(id)',
            undefined,
        ]) {
            expect(() => pnpmSpec(JSON.stringify({ packageManager: bad }))).toThrow(/packageManager/);
        }
        expect(() => pnpmSpec('{')).toThrow(/isn't JSON/);
    });

    it('keeps tools apart per Node image and pnpm version', () => {
        const key = toolsKey('node:26@sha256:1', 'pnpm@10.15.0');
        expect(key).toMatch(/^[0-9a-f]{20}$/);
        expect(toolsKey('node:26@sha256:1', 'pnpm@10.15.0')).toBe(key);
        expect(toolsKey('node:26@sha256:2', 'pnpm@10.15.0')).not.toBe(key);
        expect(toolsKey('node:26@sha256:1', 'pnpm@10.16.0')).not.toBe(key);
    });
});

describe('cleanup outcomes and the cap', () => {
    it('counts only success or a confirmed absence as removed', () => {
        expect(removalOutcome(0, '')).toBe('removed');
        expect(removalOutcome(1, 'Error response from daemon: No such container: socio-preview-pr-7')).toBe('absent');
        expect(removalOutcome(1, 'Error response from daemon: No such volume: socio-preview-pr-7-data')).toBe('absent');
        expect(
            removalOutcome(
                1,
                'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?',
            ),
        ).toBe('failed');
        expect(removalOutcome(1, 'Error response from daemon: remove socio-preview-pr-7-data: volume is in use')).toBe(
            'failed',
        );
        expect(removalOutcome(-1, 'spawn docker ENOENT')).toBe('failed');
    });

    it('counts containers left without a record against the cap', () => {
        expect(activePreviews(['pr-1', 'pr-2'], ['pr-2', 'pr-9', ''])).toEqual(['pr-1', 'pr-2', 'pr-9']);
        expect(activePreviews([], [])).toEqual([]);
    });
});

describe('model env files for Docker', () => {
    it('rewrites checked values in the literal format Docker reads', () => {
        const values = parseEnvFile(
            '# model\nexport OPENAI_API_KEY="sk-test-123"\nOPENAI_MODEL=\'gpt-test\'\nOPENAI_BASE_URL=https://api.example.com/v1\n',
        );
        expect(dockerEnvFile(values)).toBe(
            'OPENAI_API_KEY=sk-test-123\nOPENAI_MODEL=gpt-test\nOPENAI_BASE_URL=https://api.example.com/v1\n',
        );
    });

    it('refuses values Docker can’t carry, naming only the key', () => {
        expect(() => dockerEnvFile({ OPENAI_API_KEY: 'a\nb' })).toThrow(/^OPENAI_API_KEY's value has a line break/);
        expect(() => dockerEnvFile({ 'BAD-KEY': 'x' })).toThrow(UsageError);
    });
});

/**
 * The command itself, with a stand-in `docker` first on PATH that logs its
 * arguments, keeps copies of the env files `docker run` gets, and fails the
 * way FAKE_MODE says.
 */
describe('the preview command with a stand-in docker', () => {
    let root = '';
    afterEach(() => {
        if (root) {
            rmSync(root, { recursive: true, force: true });
            root = '';
        }
    });

    const setup = (mode: string, labels = '') => {
        root = mkdtempSync(join(tmpdir(), 'preview-cli-'));
        const bin = join(root, 'bin');
        const state = join(root, 'state');
        mkdirSync(bin);
        mkdirSync(join(root, 'captured'));
        writeFileSync(
            join(bin, 'docker'),
            `#!/bin/sh
echo "$*" >> "$FAKE_ROOT/docker.log"
case "$FAKE_MODE:$1" in
daemon-down:version) exit 1 ;;
daemon-down:*) echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" >&2; exit 1 ;;
absent:rm) echo "Error response from daemon: No such container: $3" >&2; exit 1 ;;
absent:volume) echo "Error response from daemon: No such volume: $4" >&2; exit 1 ;;
esac
case "$1" in
version) echo 27.0.0 ;;
ps) for name in $FAKE_LABELS; do echo "$name"; done ;;
inspect) echo false ;;
run)
    n=0
    while [ $# -gt 0 ]; do
        if [ "$1" = --env-file ]; then n=$((n + 1)); cp "$2" "$FAKE_ROOT/captured/env-$n"; fi
        shift
    done ;;
esac
exit 0
`,
        );
        chmodSync(join(bin, 'docker'), 0o755);
        const env = {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            FAKE_ROOT: root,
            FAKE_MODE: mode,
            FAKE_LABELS: labels,
            SOCIO_PREVIEW_STATE: state,
            SOCIO_PREVIEW_WORK: join(root, 'work'),
            SOCIO_PREVIEW_CONFIG: join(root, 'no-config.env'),
        };
        const cli = (...args: string[]) =>
            spawnSync(
                process.execPath,
                [join(import.meta.dirname, '..', 'scripts', 'preview', 'preview.mjs'), ...args],
                {
                    env,
                    encoding: 'utf8',
                    timeout: 30_000,
                },
            );
        return { state, cli };
    };
    const record = (fields: Partial<PreviewRecord> = {}) =>
        makeRecord({
            name: 'pr-7',
            ref: 'feat/x',
            sha: 'c'.repeat(40),
            port: 47100,
            url: 'http://localhost:47100',
            created: new Date().toISOString(),
            pr: 7,
            image: 'node:test',
            ...fields,
        });

    it('keeps the record and files and exits nonzero when Docker can’t remove the preview', () => {
        const { state, cli } = setup('daemon-down');
        writeRecord(state, record());
        mkdirSync(join(state, 'credentials'), { recursive: true });
        writeFileSync(join(state, 'credentials', 'pr-7.json'), '{}');
        const result = cli('down', '7');
        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(/Could not remove preview pr-7; its record and files are kept/);
        expect(result.stdout).not.toMatch(/Removed/);
        expect(readRecord(state, 'pr-7')).toBeDefined();
        expect(existsSync(join(state, 'credentials', 'pr-7.json'))).toBe(true);
    });

    it('treats “no such container” and “no such volume” as removed', () => {
        const { state, cli } = setup('absent');
        writeRecord(state, record());
        const result = cli('down', '7');
        expect(result.status).toBe(0);
        expect(result.stdout).toMatch(/Removed preview pr-7/);
        expect(readRecord(state, 'pr-7')).toBeUndefined();
    });

    it('prune exits nonzero and keeps what it couldn’t remove', () => {
        const { state, cli } = setup('daemon-down');
        writeRecord(state, record({ created: new Date(Date.now() - 100 * HOUR).toISOString() }));
        const result = cli('prune', '--no-gh');
        expect(result.status).toBe(1);
        expect(readRecord(state, 'pr-7')).toBeDefined();
    });

    it('refuses a new preview when labeled containers without records fill the cap', () => {
        const { cli } = setup('ok', 'pr-1 pr-2 pr-3 pr-4');
        const result = cli('up', '--pr', '5');
        expect(result.status).toBe(2);
        expect(result.stderr).toMatch(/4 previews are on this machine \(pr-1, pr-2, pr-3, pr-4\)/);
    });

    it('gives the container the checked model values in Docker’s format, in a private file', () => {
        const { state, cli } = setup('ok');
        const source = join(root, 'model.env');
        writeFileSync(source, 'export OPENAI_API_KEY="sk-test-123"\nOPENAI_MODEL=\'gpt-test\'\n', { mode: 0o600 });
        writeRecord(state, record({ modelEnv: source }));
        mkdirSync(join(root, 'work', 'pr-7', 'app'), { recursive: true });
        const result = cli('reset', '7', '--no-seed');
        // The stand-in container never becomes healthy; the env files were captured at `docker run`.
        expect(result.status).toBe(1);
        const captured = readdirSync(join(root, 'captured')).filter((file) => file.startsWith('env-'));
        expect(captured).toHaveLength(2);
        expect(readFileSync(join(root, 'captured', 'env-2'), 'utf8')).toBe(
            'OPENAI_API_KEY=sk-test-123\nOPENAI_MODEL=gpt-test\n',
        );
        expect(statSync(join(state, 'secrets', 'pr-7.model.env')).mode & 0o777).toBe(0o600);
        expect(readFileSync(join(root, 'captured', 'env-1'), 'utf8')).toMatch(
            /^SESSION_SECRET=.+\nDATA_ENCRYPTION_KEY=.+\n$/,
        );
        expect(result.stdout + result.stderr).not.toContain('sk-test-123');
        const log = readFileSync(join(root, 'docker.log'), 'utf8');
        expect(log).not.toContain('sk-test-123');
        expect(log).toMatch(/--env-file \S+\/secrets\/pr-7\.model\.env/);
    });
});
