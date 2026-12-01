import { spawn, spawnSync } from 'node:child_process';
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
    activePreviews,
    buildArgs,
    githubRepo,
    prKey,
    makeReadable,
    previewEnv,
    PREVIEW_HOME,
    previewStates,
    buildContainerName,
    cappedWriter,
    hardening,
    recheckPrunable,
    runArgs,
    toolsArgs,
    chosenNameError,
    reservedName,
    isExternal,
    buildImageFrom,
    checkTree,
    chooseImage,
    containerName,
    NODE_IMAGE,
    ownership,
    printable,
    readTreeFile,
    volumeName,
    writeNew,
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
import { acquireLock, LOCK_HELPERS } from '../scripts/preview/lock.mjs';
import { readJson } from '../scripts/preview/seed.mjs';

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
            ['#1', 'MERGED'],
            ['#2', 'OPEN'],
            ['#3', 'OPEN'],
            ['#4', 'CLOSED'],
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
        mkdirSync(join(root, 'no-git'));
        mkdirSync(join(root, 'captured'));
        writeFileSync(
            join(bin, 'docker'),
            `#!/bin/sh
# Objects are files in $FAKE_ROOT/objects named after the container or
# volume, holding the value of its preview label.
echo "$*" >> "$FAKE_ROOT/docker.log"
objects="$FAKE_ROOT/objects"
mkdir -p "$objects"
if [ "$FAKE_MODE" = daemon-down ]; then
    echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" >&2
    exit 1
fi
for last; do :; done
case "$1" in
version) echo 27.0.0 ;;
ps)
    case "$*" in
    *label=sh.socio.preview=*)
        # docker ps -a --filter label=sh.socio.preview=NAME --format {{.Names}}: containers only.
        want=""
        for arg in "$@"; do case "$arg" in label=sh.socio.preview=*) want=\${arg#label=sh.socio.preview=} ;; esac; done
        for file in "$objects"/*; do
            [ -f "$file" ] || continue
            case "\${file##*/}" in socio-preview-data-*|*-vol) continue ;; esac
            [ "$(cat "$file")" = "$want" ] && echo "\${file##*/}"
        done ;;
    *.Names*)
        for name in $FAKE_LABELS; do echo "$name"; done
        for file in "$objects"/*; do
            [ -f "$file" ] || continue
            case "\${file##*/}" in socio-preview-data-*|*-vol) continue ;; esac
            printf '%s\t%s\trunning\n' "$(cat "$file")" "\${file##*/}"
        done ;;
    *) for name in $FAKE_LABELS; do echo "$name"; done ;;
    esac ;;
inspect)
    case "$*" in
    *State.Running*) case "$FAKE_MODE" in hang|build-ok-hang) echo true ;; *) echo false ;; esac ;;
    *State.Status*) echo "exited, exit code 1, out of memory false" ;;
    *)
        if [ -f "$objects/$last" ]; then cat "$objects/$last"; else echo "Error: No such object: $last" >&2; exit 1; fi ;;
    esac ;;
logs)
    # The branch's app may print anything: an OSC 52 clipboard write, a screen clear, a bell.
    printf 'out \\033]52;c;SGVsbG8=\\007hello\\033[2J\\n'
    printf 'err \\033]0;title\\007world\\n' >&2 ;;
rm)
    case "$FAKE_MODE:$last" in
    build-stuck:socio-preview-build-*)
        echo "Error response from daemon: cannot remove container /$last: could not kill: tried to kill container, but did not receive an exit event" >&2
        exit 1 ;;
    esac
    rm -f "$objects/$last" ;;
logs) ;;
volume)
    case "$2" in
    ls)
        # docker volume ls --filter label=sh.socio.preview=NAME --format {{.Name}}: volumes only.
        want=""
        for arg in "$@"; do case "$arg" in label=sh.socio.preview=*) want=\${arg#label=sh.socio.preview=} ;; esac; done
        for file in "$objects"/socio-preview-data-* "$objects"/*-vol; do
            [ -f "$file" ] || continue
            [ "$(cat "$file")" = "$want" ] && echo "\${file##*/}"
        done ;;
    inspect)
        if [ -f "$objects/$last" ]; then cat "$objects/$last"; else echo "Error response from daemon: volume $last not found" >&2; exit 1; fi ;;
    rm)
        if [ "$FAKE_MODE" = volume-in-use ] && [ -f "$objects/$last" ]; then
            echo "Error response from daemon: remove $last: volume is in use - [abc]" >&2; exit 1
        fi
        rm -f "$objects/$last" ;;
    create) echo "\${4#*=}" > "$objects/$last" ;;
    esac ;;
run)
    n=0
    name=""
    label=""
    tools=""
    while [ $# -gt 0 ]; do
        case "$1" in
        --env-file) n=$((n + 1)); cp "$2" "$FAKE_ROOT/captured/env-$n" ;;
        --name) name=$2 ;;
        --label) [ -n "$label" ] || label=\${2#*=} ;;
        -v) case "$2" in *:/tools) tools=\${2%:/tools} ;; esac ;;
        esac
        shift
    done
    echo "$label" > "$objects/$name"
    case "$name" in
    socio-preview-tools-*)
        # What corepack would leave: pnpm's CLI for the version the tests' package.json names.
        mkdir -p "$tools/corepack/v1/pnpm/10.15.0/bin"
        echo "// pnpm" > "$tools/corepack/v1/pnpm/10.15.0/bin/pnpm.cjs"
        rm -f "$objects/$name" ;;
    socio-preview-run-*)
        if [ "$FAKE_MODE" = slow-launch ]; then
            # Docker has made the container but \`docker run\` hasn't returned yet.
            echo launching > "$FAKE_ROOT/launching"
            sleep 60
        fi ;;
    socio-preview-build-*)
        case "$FAKE_MODE" in build-ok|build-ok-hang)
            # A build that succeeds; --rm takes its container away.
            rm -f "$objects/$name"
            exit 0 ;;
        esac
        if [ "$FAKE_MODE" = build-client-dies ] || [ "$FAKE_MODE" = build-stuck ]; then
            # The client fails while the container keeps running.
            exit 1
        fi
        # A build that runs until it is stopped.
        echo started > "$FAKE_ROOT/build-started"
        sleep 60
        rm -f "$objects/$name" ;;
    esac ;;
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
            SOCIO_PREVIEW_MAX_LOAD: '100000',
            // As in CI, where the tests run on a copy without .git: no command may need this checkout's git.
            SOCIO_PREVIEW_REPO: join(root, 'no-git'),
            GIT_CEILING_DIRECTORIES: root,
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
        const object = (name: string, label: string) => {
            mkdirSync(join(root, 'objects'), { recursive: true });
            writeFileSync(join(root, 'objects', name), `${label}\n`);
        };
        const dockerLog = () =>
            existsSync(join(root, 'docker.log')) ? readFileSync(join(root, 'docker.log'), 'utf8') : '';
        /** Starts the command without waiting; resolves once its output matches `ready`. */
        const start = (ready: RegExp, ...rest: (string | Record<string, string>)[]) => {
            const extra = rest.find((item): item is Record<string, string> => typeof item === 'object') ?? {};
            const args = rest.filter((item): item is string => typeof item === 'string');
            const child = spawn(
                process.execPath,
                [join(import.meta.dirname, '..', 'scripts', 'preview', 'preview.mjs'), ...args],
                {
                    env: { ...env, ...extra },
                },
            );
            let stdout = '';
            let stderr = '';
            child.stdout.on('data', (chunk) => (stdout += chunk));
            child.stderr.on('data', (chunk) => (stderr += chunk));
            const exited = new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) =>
                child.on('close', (status) => resolve({ status, stdout, stderr })),
            );
            const waiting = new Promise<void>((resolve, reject) => {
                const timer = setInterval(() => {
                    if (ready.test(stdout)) {
                        clearInterval(timer);
                        resolve();
                    }
                }, 50);
                void exited.then(() => {
                    clearInterval(timer);
                    reject(new Error(`exited before ${ready}: ${stdout}${stderr}`));
                });
            });
            // Tests that don't wait on `waiting` shouldn't see it reject when the command exits.
            waiting.catch(() => {});
            return { waiting, exited, child };
        };
        return { state, env, cli, object, dockerLog, start };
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

    it('treats containers and volumes that don’t exist as removed', () => {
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
        const { state, cli, object } = setup('ok');
        object('socio-preview-run-pr-7', 'pr-7');
        object('socio-preview-data-pr-7', 'pr-7');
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

    const secretsFile = (state: string) => {
        mkdirSync(join(state, 'secrets'), { recursive: true });
        const file = join(state, 'secrets', 'pr-7.env');
        writeFileSync(file, 'SESSION_SECRET=old-session\nDATA_ENCRYPTION_KEY=old-key\n', { mode: 0o600 });
        return file;
    };

    it('reset keeps the keys and starts nothing when the volume can’t be removed', () => {
        const { state, cli, object, dockerLog } = setup('volume-in-use');
        object('socio-preview-run-pr-7', 'pr-7');
        object('socio-preview-data-pr-7', 'pr-7');
        writeRecord(state, record());
        const file = secretsFile(state);
        const result = cli('reset', '7', '--no-seed');
        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(/volume is in use/);
        expect(result.stderr).toMatch(/Its data and keys are kept/);
        expect(readFileSync(file, 'utf8')).toBe('SESSION_SECRET=old-session\nDATA_ENCRYPTION_KEY=old-key\n');
        expect(dockerLog()).not.toMatch(/^(run|volume create) /m);
    });

    it('reset changes nothing when the volume of that name isn’t the preview’s', () => {
        const { state, cli, object, dockerLog } = setup('ok');
        object('socio-preview-run-pr-7', 'pr-7');
        object('socio-preview-data-pr-7', 'someone-else');
        writeRecord(state, record());
        const file = secretsFile(state);
        const result = cli('reset', '7');
        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(/Nothing was changed/);
        expect(readFileSync(file, 'utf8')).toMatch(/old-key/);
        expect(dockerLog()).not.toMatch(/^(rm|volume rm|run|volume create) /m);
    });

    /** Polls until `test` is true, for at most 20 s. */
    const until = async (test: () => boolean) => {
        for (let i = 0; i < 400 && !test(); i++) {
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(test()).toBe(true);
    };

    it('logs strips escape sequences from both streams, following too', async () => {
        const { cli, start } = setup('ok');
        const once = cli('logs', '7', '--tail', '5');
        expect(once.status).toBe(0);
        for (const text of [once.stdout, once.stderr]) {
            // oxlint-disable-next-line no-control-regex -- control characters are what this checks for
            expect(text).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f]/);
        }
        expect(once.stdout).toBe('out ]52;c;SGVsbG8=hello[2J\n');
        expect(once.stderr).toBe('err ]0;titleworld\n');
        const following = start(/./, 'logs', '7', '-f');
        const result = await following.exited;
        expect(result.status).toBe(0);
        // oxlint-disable-next-line no-control-regex -- escape and bell are what this checks for
        expect(result.stdout + result.stderr).not.toMatch(/\u001b|\u0007/);
        expect(result.stdout).toMatch(/hello/);
    }, 20_000);

    it('prune asks gh about the recorded repository only, never GH_REPO', () => {
        const { state, env } = setup('ok');
        const bin = join(root, 'bin');
        writeFileSync(
            join(bin, 'gh'),
            '#!/bin/sh\nif [ "$1" = --version ]; then echo gh 2; exit 0; fi\necho "$* GH_REPO=${GH_REPO:-unset}" >> "$FAKE_ROOT/gh.log"\necho MERGED\n',
        );
        chmodSync(join(bin, 'gh'), 0o755);
        writeRecord(state, record({ name: 'pr-7', pr: 7, repo: 'example-org/app' }));
        writeRecord(state, record({ name: 'pr-8', pr: 8, port: 47101 })); // made before records had a repository
        const result = spawnSync(
            process.execPath,
            [join(import.meta.dirname, '..', 'scripts', 'preview', 'preview.mjs'), 'prune'],
            { env: { ...env, GH_REPO: 'attacker/other' }, encoding: 'utf8', timeout: 30_000 },
        );
        expect(result.status, result.stderr).toBe(0);
        const asked = readFileSync(join(root, 'gh.log'), 'utf8');
        expect(asked).toBe('pr view 7 --json state --jq .state --repo example-org/app GH_REPO=unset\n');
        expect(result.stdout).toMatch(/Removed pr-7: PR #7 is merged/);
        expect(result.stdout).toMatch(/No repository recorded for pr-8: pruned by age only/);
        expect(readRecord(state, 'pr-8')).toBeDefined();
    });

    it('SOCIO_PREVIEW_KEEP_FAILED keeps the started preview container, and nothing else', async () => {
        const { start, dockerLog } = setup('build-ok');
        const upping = start(/./, 'up', '--ref', 'main', '--no-seed', {
            ...branchRepo(),
            SOCIO_PREVIEW_KEEP_FAILED: '1',
        });
        const result = await upping.exited;
        expect(result.status, result.stderr).toBe(1);
        expect(result.stdout, result.stderr).toMatch(/Kept the half-made preview main/);
        expect(existsSync(join(root, 'objects', 'socio-preview-run-main'))).toBe(true);
        expect(dockerLog()).not.toMatch(/^rm -f socio-preview-run-main$/m);
        // The build's container went as usual.
        expect(existsSync(join(root, 'objects', 'socio-preview-build-main'))).toBe(false);
    }, 30_000);

    it('SOCIO_PREVIEW_KEEP_FAILED still removes everything on a signal', async () => {
        const { start } = setup('build-ok-hang');
        const upping = start(/./, 'up', '--ref', 'main', '--no-seed', {
            ...branchRepo(),
            SOCIO_PREVIEW_KEEP_FAILED: '1',
        });
        await until(() => existsSync(join(root, 'objects', 'socio-preview-run-main')));
        upping.child.kill('SIGTERM');
        const result = await upping.exited;
        expect(result.status, result.stderr).toBe(143);
        expect(result.stderr).toMatch(/Stopped and removed socio-preview-run-main/);
        expect(existsSync(join(root, 'objects', 'socio-preview-run-main'))).toBe(false);
    }, 30_000);

    it('SIGTERM while a preview starts removes its container, confirms it, and frees the lock', async () => {
        const { state, start, object, dockerLog, cli } = setup('hang');
        object('socio-preview-run-pr-7', 'pr-7');
        object('socio-preview-data-pr-7', 'pr-7');
        writeRecord(state, record());
        mkdirSync(join(root, 'work', 'previews', 'pr-7', 'app'), { recursive: true });
        const resetting = start(/./, 'reset', '7', '--no-seed');
        // Started: the preview's container exists and the command waits for it to be healthy.
        await until(() => /^run --detach --name socio-preview-run-pr-7/m.test(dockerLog()));
        await until(() => /State\.Running/.test(dockerLog()));
        resetting.child.kill('SIGTERM');
        const result = await resetting.exited;
        expect(result.status).toBe(143);
        expect(result.stderr).toMatch(/Stopped and removed socio-preview-run-pr-7/);
        expect(existsSync(join(root, 'objects', 'socio-preview-run-pr-7'))).toBe(false);
        const after = dockerLog().split(/^run --detach/m)[1];
        expect(after).toMatch(/^rm -f socio-preview-run-pr-7$/m);
        // The lock went with the process: the next command doesn't wait.
        const next = cli('ls');
        expect(next.stdout).not.toMatch(/Waiting/);
    }, 30_000);

    it('SIGTERM while `docker run` is still launching the preview removes the container it made', async () => {
        const { state, start, object, dockerLog } = setup('slow-launch');
        object('socio-preview-run-pr-7', 'pr-7');
        object('socio-preview-data-pr-7', 'pr-7');
        writeRecord(state, record());
        mkdirSync(join(root, 'work', 'previews', 'pr-7', 'app'), { recursive: true });
        const resetting = start(/./, 'reset', '7', '--no-seed');
        await until(() => existsSync(join(root, 'launching')));
        resetting.child.kill('SIGTERM');
        const result = await resetting.exited;
        expect(result.status, result.stderr).toBe(143);
        expect(result.stderr).toMatch(/Stopped and removed socio-preview-run-pr-7/);
        expect(existsSync(join(root, 'objects', 'socio-preview-run-pr-7'))).toBe(false);
        expect(dockerLog().split(/^run --detach/m)[1]).toMatch(/^rm -f socio-preview-run-pr-7$/m);
    }, 30_000);

    /** A branch to build: a repository of its own, which is also its remote. */
    const branchRepo = () => {
        const repo = join(root, 'repo');
        mkdirSync(repo);
        writeFileSync(join(repo, 'Dockerfile'), `FROM ${NODE_IMAGE} AS build\n`);
        writeFileSync(
            join(repo, 'package.json'),
            JSON.stringify({ name: 'x', packageManager: `pnpm@10.15.0+sha512.${'ab'.repeat(64)}` }),
        );
        const git = (...args: string[]) =>
            spawnSync('git', ['-C', repo, '-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], {
                encoding: 'utf8',
            });
        git('init', '-q', '-b', 'main');
        git('add', '.');
        git('commit', '-q', '-m', 'branch');
        return { SOCIO_PREVIEW_REPO: repo, SOCIO_PREVIEW_REMOTE: repo };
    };

    it('removes a build container its docker client left running, before deleting anything', async () => {
        const { start, dockerLog } = setup('build-client-dies');
        const building = start(/./, 'up', '--ref', 'main', '--no-seed', branchRepo());
        const result = await building.exited;
        expect(result.status, result.stderr).toBe(1);
        expect(result.stderr).toMatch(/The build failed \(exit 1\)/);
        const after = dockerLog().split(/^run --rm --name socio-preview-build-main/m)[1] ?? '';
        expect(after).toMatch(/^rm -f socio-preview-build-main$/m);
        expect(existsSync(join(root, 'objects', 'socio-preview-build-main'))).toBe(false);
    }, 30_000);

    it('keeps the folders and says so when a left-behind build container can’t be removed', async () => {
        const { start, cli } = setup('build-stuck');
        const building = start(/./, 'up', '--ref', 'main', '--no-seed', branchRepo());
        const result = await building.exited;
        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(/couldn't be confirmed gone/);
        expect(result.stderr).toMatch(/Could not confirm socio-preview-build-main is gone/);
        // The build's folder is kept, and the container shows as that preview's, busy.
        const kept = readdirSync(join(root, 'work', 'previews', 'main')).filter((file) => file.startsWith('build-'));
        expect(kept).toHaveLength(1);
        expect(existsSync(join(root, 'objects', 'socio-preview-build-main'))).toBe(true);
        const listed = cli('ls');
        expect(listed.stderr).toMatch(
            /Containers without a record.*main \[running, busy \(build\)\]|main \[busy \(build\)\]/,
        );
        expect(listed.stdout + listed.stderr).not.toMatch(/Waiting/);
    }, 30_000);

    it('up refuses a name whose earlier preview left a container behind', () => {
        const { cli, object, dockerLog } = setup('ok');
        object('socio-preview-build-main', 'main');
        const result = cli('up', '--ref', 'main', '--name', 'main');
        expect(result.status).toBe(2);
        expect(result.stderr).toMatch(/left socio-preview-build-main behind/);
        expect(dockerLog()).not.toMatch(/^(rm|run) /m);
    });

    it('SIGTERM during a build stops and removes the build container before exiting', async () => {
        const { start, dockerLog } = setup('ok');
        const building = start(/./, 'up', '--ref', 'main', '--no-seed', branchRepo());
        await until(() => existsSync(join(root, 'build-started')));
        building.child.kill('SIGTERM');
        const result = await building.exited;
        expect(result.status, result.stderr).toBe(143);
        expect(result.stderr).toMatch(/Stopped and removed socio-preview-build-main/);
        expect(dockerLog()).toMatch(/^rm -f socio-preview-build-main$/m);
        expect(existsSync(join(root, 'objects', 'socio-preview-build-main'))).toBe(false);
        // The tool preparation ran in its own named container, which was gone already.
        expect(dockerLog()).toMatch(/--name socio-preview-tools-[0-9a-f]{20}/);
    }, 30_000);

    it('prune keeps a preview that was replaced while it waited for the lock', async () => {
        const { state, start, dockerLog } = setup('ok');
        writeRecord(state, record({ name: 'pr-7', created: new Date(Date.now() - 100 * HOUR).toISOString() }));
        // Another command holds the lock: this test.
        mkdirSync(state, { recursive: true });
        const held = await acquireLock(join(state, 'lock'));
        const pruning = start(/Waiting for another preview command/, 'prune', '--no-gh');
        await pruning.waiting;
        // Meanwhile pr-7 becomes an external record, then the lock is released.
        const file = join(recordsDir(state), 'pr-7.json');
        const external = JSON.stringify({ name: 'pr-7', port: 47100, url: 'https://preview-pr-7.example.com' });
        writeFileSync(file, external);
        await held.release();
        const result = await pruning.exited;
        expect(result.status).toBe(0);
        expect(result.stdout).toMatch(/Kept pr-7: its record is gone or is no longer one this command made/);
        expect(readFileSync(file, 'utf8')).toBe(external);
        expect(dockerLog()).not.toMatch(/^(rm|volume rm) /m);
    }, 20_000);

    it('prune keeps a preview recreated under the same name while it waited', async () => {
        const { state, start, dockerLog } = setup('ok');
        writeRecord(state, record({ name: 'pr-7', created: new Date(Date.now() - 100 * HOUR).toISOString() }));
        mkdirSync(state, { recursive: true });
        const held = await acquireLock(join(state, 'lock'));
        const pruning = start(/Waiting for another preview command/, 'prune', '--no-gh');
        await pruning.waiting;
        writeRecord(state, record({ name: 'pr-7' })); // a new preview: new id, made now
        await held.release();
        const result = await pruning.exited;
        expect(result.status).toBe(0);
        expect(result.stdout).toMatch(/Kept pr-7: it was replaced by another preview of the same name/);
        expect(readRecord(state, 'pr-7')).toBeDefined();
        expect(dockerLog()).not.toMatch(/^(rm|volume rm) /m);
    }, 20_000);

    it('isn’t blocked by the lock file a killed command left behind', () => {
        const { state, cli } = setup('absent');
        writeRecord(state, record());
        mkdirSync(state, { recursive: true });
        // The file stays; only a live holder's kernel lock on it blocks.
        writeFileSync(join(state, 'lock'), '4194399 old holder\n');
        const result = cli('down', '7');
        expect(result.status).toBe(0);
        expect(result.stdout).not.toMatch(/Waiting/);
        expect(readdirSync(state).filter((file) => file.startsWith('lock'))).toEqual(['lock']);
    });

    it('ls says states are unknown, and fails, when Docker doesn’t answer', () => {
        const { state, cli } = setup('daemon-down');
        writeRecord(state, record());
        const result = cli('ls');
        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(/states are unknown/);
        expect(result.stdout).toMatch(/pr-7\s+#7\s+\S+\s+unknown/);
    });

    it('never takes the shared tools for a preview named tools', () => {
        const { state, cli, dockerLog } = setup('ok');
        const tools = join(root, 'work', 'tools', 'abc');
        mkdirSync(tools, { recursive: true });
        writeFileSync(join(tools, '.ready'), 'pnpm');
        const missing = cli('down', 'tools');
        expect(missing.status).toBe(2);
        expect(missing.stderr).toMatch(/No preview "tools" here/);
        expect(existsSync(join(tools, '.ready'))).toBe(true);
        // A real preview named tools keeps its files under previews/tools, and down removes only those.
        writeRecord(state, record({ name: 'tools', pr: null }));
        mkdirSync(join(root, 'work', 'previews', 'tools', 'app'), { recursive: true });
        const removed = cli('down', 'tools');
        expect(removed.status).toBe(0);
        expect(existsSync(join(root, 'work', 'previews', 'tools'))).toBe(false);
        expect(existsSync(join(tools, '.ready'))).toBe(true);
        expect(dockerLog()).not.toMatch(/work\/tools/);
    });

    it('lists an external record and never changes, prunes or reuses it', () => {
        const { state, cli, dockerLog } = setup('ok');
        mkdirSync(recordsDir(state), { recursive: true });
        const file = join(recordsDir(state), 'erden-ui.json');
        const text = JSON.stringify({ name: 'erden-ui', port: 47077, url: 'https://preview-erden-ui.example.com' });
        writeFileSync(file, text);
        const listed = cli('ls');
        expect(listed.status).toBe(0);
        expect(listed.stdout).toMatch(/erden-ui\s+-\s+-\s+external\s+-\s+https:\/\/preview-erden-ui\.example\.com/);
        expect(listed.stdout + listed.stderr).not.toMatch(/Skipped/);
        for (const args of [
            ['down', 'erden-ui'],
            ['reset', 'erden-ui'],
            ['update', 'erden-ui'],
            ['up', '--name', 'erden-ui'],
        ]) {
            const result = cli(...args);
            expect(result.status, args.join(' ')).toBe(2);
            expect(result.stderr).toMatch(/isn't managed by pnpm preview/);
        }
        expect(cli('prune', '--ttl', '1m', '--no-gh').stdout).toMatch(/Nothing to prune/);
        expect(readFileSync(file, 'utf8')).toBe(text);
        expect(dockerLog()).not.toMatch(/^(rm|volume rm|run) /m);
    });

    it('down leaves alone a container of the preview’s name without its label, and says so', () => {
        const { state, cli, object, dockerLog } = setup('ok');
        object('socio-preview-run-feature', 'feature-build');
        writeRecord(state, record({ name: 'feature', pr: null }));
        const result = cli('down', 'feature');
        expect(result.status).toBe(0);
        expect(result.stderr).toMatch(
            /socio-preview-run-feature exists without sh\.socio\.preview=feature: left alone/,
        );
        expect(dockerLog()).not.toMatch(/^rm -f socio-preview-run-feature$/m);
        expect(existsSync(join(root, 'objects', 'socio-preview-run-feature'))).toBe(true);
    });

    it('down finds a leftover tools container by its label and removes it before the record', () => {
        const { state, cli, object, dockerLog } = setup('ok');
        object('socio-preview-tools-4a9c340841da04cffd2e', 'pr-7');
        object('socio-preview-run-pr-7', 'pr-7');
        object('socio-preview-data-pr-7', 'pr-7');
        writeRecord(state, record());
        const result = cli('down', '7');
        expect(result.status, result.stderr).toBe(0);
        expect(dockerLog()).toMatch(/^rm -f socio-preview-tools-4a9c340841da04cffd2e$/m);
        expect(readdirSync(join(root, 'objects'))).toEqual([]);
        expect(readRecord(state, 'pr-7')).toBeUndefined();
    });

    it('down removes an unknown container and volume that carry the label, whatever their names', () => {
        const { state, cli, object } = setup('ok');
        object('something-else', 'pr-7');
        object('scratch-vol', 'pr-7');
        object('not-ours', 'pr-8');
        writeRecord(state, record());
        const result = cli('down', '7');
        expect(result.status, result.stderr).toBe(0);
        expect(readdirSync(join(root, 'objects'))).toEqual(['not-ours']);
        expect(readRecord(state, 'pr-7')).toBeUndefined();
    });

    it('down keeps the record and files when something carrying the label can’t be removed', () => {
        const { state, cli, object } = setup('build-stuck');
        object('socio-preview-build-pr-7', 'pr-7');
        writeRecord(state, record());
        mkdirSync(join(root, 'work', 'previews', 'pr-7', 'app'), { recursive: true });
        const result = cli('down', '7');
        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(/record and files are kept/);
        expect(readRecord(state, 'pr-7')).toBeDefined();
        expect(existsSync(join(root, 'work', 'previews', 'pr-7', 'app'))).toBe(true);
    });

    it('prune, reset, update and up all find leftovers by label', () => {
        const { state, cli, object, dockerLog } = setup('ok');
        // up: refuses a name whose leftovers carry its label, whatever they are called.
        object('mystery', 'feat');
        const up = cli('up', '--ref', 'main', '--name', 'feat');
        expect(up.status).toBe(2);
        expect(up.stderr).toMatch(/left mystery behind/);
        // prune: removes a due preview's labeled extras before its record.
        object('extra-for-pr-7', 'pr-7');
        writeRecord(state, record({ created: new Date(Date.now() - 100 * HOUR).toISOString() }));
        const pruned = cli('prune', '--no-gh');
        expect(pruned.status, pruned.stderr).toBe(0);
        expect(existsSync(join(root, 'objects', 'extra-for-pr-7'))).toBe(false);
        expect(readRecord(state, 'pr-7')).toBeUndefined();
        // reset: removes labeled extras (containers, then volumes) before new keys.
        object('extra-for-pr-9', 'pr-9');
        object('extra-pr-9-vol', 'pr-9');
        writeRecord(state, record({ name: 'pr-9', pr: 9 }));
        mkdirSync(join(root, 'work', 'previews', 'pr-9', 'app'), { recursive: true });
        cli('reset', '9', '--no-seed');
        expect(existsSync(join(root, 'objects', 'extra-for-pr-9'))).toBe(false);
        expect(existsSync(join(root, 'objects', 'extra-pr-9-vol'))).toBe(false);
        expect(dockerLog()).toMatch(/rm -f extra-for-pr-9[\s\S]*volume rm -f extra-pr-9-vol[\s\S]*volume create/);
    });
});

describe('names, ownership and trusted inputs', () => {
    it('keeps run, build and data names apart, whatever the preview names', () => {
        const names = [
            'feature',
            'feature-build',
            'build-feature',
            'run-feature',
            'data-feature',
            'feature-data',
            'pr-7',
        ];
        const all = names.flatMap((name) => [containerName(name), buildContainerName(name), volumeName(name)]);
        expect(new Set(all).size).toBe(all.length);
        expect(buildContainerName('feature')).not.toBe(containerName('feature-build'));
        expect(containerName('feature')).toBe('socio-preview-run-feature');
        expect(buildContainerName('feature')).toBe('socio-preview-build-feature');
        expect(volumeName('feature')).toBe('socio-preview-data-feature');
    });

    it('owns an object only when its label names the preview', () => {
        expect(ownership(0, '', 'pr-7\n', 'pr-7')).toBe('ours');
        expect(ownership(0, '', 'pr-70', 'pr-7')).toBe('foreign');
        expect(ownership(0, '', '<no value>', 'pr-7')).toBe('foreign');
        expect(ownership(1, 'Error: No such object: socio-preview-run-pr-7', '', 'pr-7')).toBe('absent');
        expect(ownership(1, 'Error response from daemon: get x: no such volume', '', 'pr-7')).toBe('absent');
        // What Docker 27 says for a missing volume.
        expect(ownership(1, 'Error response from daemon: volume socio-preview-data-pr-7 not found', '', 'pr-7')).toBe(
            'absent',
        );
        expect(removalOutcome(1, 'Error response from daemon: volume socio-preview-data-pr-7 not found')).toBe(
            'absent',
        );
        expect(ownership(1, 'Cannot connect to the Docker daemon', '', 'pr-7')).toBe('failed');
    });

    it('builds only in the pinned Node image or one the machine allows', () => {
        const dockerfile = readFileSync(join(import.meta.dirname, '..', 'Dockerfile'), 'utf8');
        // Bump NODE_IMAGE with the Dockerfile.
        expect(buildImageFrom(dockerfile)).toBe(NODE_IMAGE);
        expect(chooseImage(NODE_IMAGE)).toEqual({ image: NODE_IMAGE, asked: NODE_IMAGE, allowed: true });
        const other = `node:27-slim@sha256:${'e'.repeat(64)}`;
        expect(chooseImage(other).image).toBe(NODE_IMAGE);
        expect(chooseImage(other, [other]).image).toBe(other);
        expect(chooseImage('attacker/node:latest', ['attacker/node:latest']).image).toBe(NODE_IMAGE);
        expect(chooseImage(undefined).image).toBe(NODE_IMAGE);
        expect(loadSettings({ SOCIO_PREVIEW_NODE_IMAGES: ` ${other} , ` }).images).toEqual([other]);
    });

    describe('files a container or a branch wrote', () => {
        let dir = '';
        afterEach(() => {
            if (dir) {
                rmSync(dir, { recursive: true, force: true });
                dir = '';
            }
        });

        it('refuses every link in the tools folder, the alias-then-dot-dot escape included', () => {
            dir = mkdtempSync(join(tmpdir(), 'preview-tree-'));
            const tree = join(dir, 'tools');
            mkdirSync(join(tree, 'a', 'b'), { recursive: true });
            writeFileSync(join(tree, 'a', 'b', 'file'), 'x');
            writeFileSync(join(dir, 'outside'), 'secret');
            expect(() => checkTree(tree)).not.toThrow();
            // `alias -> .` and `escape -> alias/../outside`: read as text, the second stays inside; resolved, it doesn't.
            symlinkSync('.', join(tree, 'alias'));
            symlinkSync('alias/../outside', join(tree, 'escape'));
            expect(readFileSync(join(tree, 'escape'), 'utf8')).toBe('secret');
            expect(() => checkTree(tree)).toThrow(/is a link; the tools folder may hold none/);
            rmSync(join(tree, 'alias'));
            rmSync(join(tree, 'escape'));
            // Even a link that stays inside is refused: the tools layout has none.
            symlinkSync('b/file', join(tree, 'a', 'inside'));
            expect(() => checkTree(tree)).toThrow(/a\/inside is a link/);
        });

        it('never writes through a link', () => {
            dir = mkdtempSync(join(tmpdir(), 'preview-tree-'));
            const victim = join(dir, 'victim');
            writeFileSync(victim, 'keep me');
            symlinkSync(victim, join(dir, '.ready'));
            expect(() => writeNew(join(dir, '.ready'), 'overwritten')).toThrow();
            expect(readFileSync(victim, 'utf8')).toBe('keep me');
            writeNew(join(dir, 'fresh'), 'ok', 0o600);
            expect(statSync(join(dir, 'fresh')).mode & 0o777).toBe(0o600);
            expect(() => writeNew(join(dir, 'fresh'), 'again')).toThrow();
        });

        it('reads a branch’s files only when they are files', () => {
            dir = mkdtempSync(join(tmpdir(), 'preview-tree-'));
            writeFileSync(join(dir, 'secret'), 'host secret');
            mkdirSync(join(dir, 'src'));
            symlinkSync(join(dir, 'secret'), join(dir, 'src', 'Dockerfile'));
            writeFileSync(join(dir, 'src', 'package.json'), '{}');
            expect(() => readTreeFile(join(dir, 'src'), 'Dockerfile')).toThrow(/is a link/);
            expect(readTreeFile(join(dir, 'src'), 'package.json')).toBe('{}');
            expect(() => readTreeFile(join(dir, 'src'), 'package.json', 1)).toThrow(/at most 1 bytes/);
            expect(() => readTreeFile(join(dir, 'src'), 'missing')).toThrow(/missing from the tree/);
        });
    });

    it('prints branch text without escape sequences', () => {
        expect(printable('ok\u001b]0;title\u0007 \u001b[2Jdone\n\tline\r')).toBe('ok]0;title [2Jdone\n\tline');
    });
});

describe('external records', () => {
    it('tells external records from preview records and broken files', () => {
        expect(isExternal({ name: 'erden-ui', port: 47077, url: 'https://x.example.com', note: 'hand-made' })).toBe(
            true,
        );
        expect(isExternal({ name: 'erden-ui', port: '47077' })).toBe(false);
        expect(isExternal({ name: 'Bad Name', port: 47077 })).toBe(false);
        expect(
            isExternal({
                name: 'pr-7',
                ref: 'x',
                sha: 'a'.repeat(40),
                port: 47100,
                url: 'http://localhost:47100',
                created: '2026-12-01T00:00:00Z',
                pr: 7,
            }),
        ).toBe(false);
    });
});

describe('one reading of a bare number', () => {
    it('refuses chosen names a PR’s preview uses', () => {
        for (const name of ['123', '0', 'pr-123', 'pr-1']) {
            expect(() => parseArgs(['up', '--ref', 'main', '--name', name]), name).toThrow(/PR's preview name/);
            expect(chosenNameError(name, false)).toBeDefined();
        }
        expect(parseArgs(['up', '.', '--name', 'ref-123']).options.name).toBe('ref-123');
        expect(chosenNameError('pr-x', false)).toBeUndefined();
        expect(chosenNameError('demo', false)).toBeUndefined();
    });

    it('prefixes refs named like a PR’s preview', () => {
        expect(previewName({ ref: '123' })).toBe('ref-123');
        expect(previewName({ ref: 'origin/77' })).toBe('ref-77');
        expect(previewName({ ref: 'pr-12' })).toBe('ref-pr-12');
        expect(previewName({ ref: 'PR_12' })).toBe('ref-pr-12');
        expect(previewName({ ref: 'pr-12-fix' })).toBe('pr-12-fix');
        expect(previewName({ local: true }, { branch: '123' })).toBe('local-123');
        expect(reservedName(previewName({ ref: '4'.repeat(60) }))).toBe(false);
    });

    it('reads a bare number as a PR and nothing else', () => {
        expect(targetName('123')).toBe('pr-123');
        expect(parseArgs(['reset', '123']).target).toBe('pr-123');
        expect(parseArgs(['down', 'ref-123']).target).toBe('ref-123');
    });
});

describe('limits on every container', () => {
    const settings = loadSettings({}, {}, 8);
    const kinds = {
        tools: toolsArgs({
            key: 'abc123',
            preview: 'pr-7',
            user: '1000:1000',
            image: NODE_IMAGE,
            staging: '/w/tools/.staging-x',
            spec: 'pnpm@10.15.0',
        }),
        build: buildArgs({
            name: 'pr-7',
            user: '1000:1000',
            image: NODE_IMAGE,
            settings,
            commit: 'abc',
            mounts: ['-v', '/w/src:/work/src:ro'],
        }),
        run: runArgs({
            name: 'pr-7',
            image: NODE_IMAGE,
            settings,
            port: 47100,
            app: '/w/previews/pr-7/app',
            envFiles: ['/s/secrets/pr-7.env'],
            env: { PORT: '4310' },
        }),
    };
    const value = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

    for (const [kind, args] of Object.entries(kinds)) {
        it(`limits and hardens the ${kind} container`, () => {
            expect(Number(value(args, '--pids-limit'))).toBeGreaterThan(0);
            expect(Number(value(args, '--pids-limit'))).toBeLessThanOrEqual(4096);
            expect(Number(value(args, '--cpus'))).toBeGreaterThan(0);
            expect(value(args, '--memory')).toMatch(/^\d+[kmg]$/);
            expect(value(args, '--memory-swap')).toBe(value(args, '--memory'));
            expect(value(args, '--cap-drop')).toBe('ALL');
            expect(value(args, '--security-opt')).toBe('no-new-privileges');
            expect(value(args, '--user')).toMatch(/^\d+:\d+$/);
            expect(args.filter((arg) => arg.startsWith('max-'))).toEqual(['max-size=10m', 'max-file=2']);
            expect(args.join(' ')).not.toMatch(/docker\.sock|--privileged|--network[= ]host/);
            // The image is the trusted one, right where docker run expects it.
            expect(args).toContain(NODE_IMAGE);
        });
    }

    it('takes the preview’s process limits from the settings and refuses none', () => {
        const custom = loadSettings({ SOCIO_PREVIEW_PIDS: '512', SOCIO_PREVIEW_BUILD_PIDS: '1024' });
        expect(
            value(
                runArgs({ name: 'x', image: 'i', settings: custom, port: 1, app: '/a', envFiles: [], env: {} }),
                '--pids-limit',
            ),
        ).toBe('512');
        expect(
            value(
                buildArgs({ name: 'x', user: '1:1', image: 'i', settings: custom, commit: 'c', mounts: [] }),
                '--pids-limit',
            ),
        ).toBe('1024');
        expect(() => loadSettings({ SOCIO_PREVIEW_PIDS: '0' })).toThrow(/SOCIO_PREVIEW_PIDS/);
        expect(() => hardening({ user: '1:1', cpus: '1', memory: '1g', pids: '' })).toThrow(/pids limit/);
    });
});

describe('prune, again under the lock', () => {
    const now = Date.parse('2026-12-01T12:00:00Z');
    const old = makeRecord({
        name: 'pr-7',
        ref: 'x',
        sha: 'a'.repeat(40),
        port: 47100,
        url: 'http://localhost:47100',
        created: new Date(now - 100 * HOUR).toISOString(),
        pr: 7,
    });
    const options = { now, ttlMs: 72 * HOUR };

    it('goes ahead only for the same preview, still due', () => {
        expect(recheckPrunable(old, { ...old }, options)).toEqual({ reason: 'older than 3d' });
        expect(recheckPrunable(old, undefined, options).skip).toMatch(/gone/);
        expect(recheckPrunable(old, { name: 'pr-7', port: 47100 }, options).skip).toMatch(
            /no longer one this command made/,
        );
        expect(recheckPrunable(old, { ...old, id: 'other' }, options).skip).toMatch(/replaced/);
        expect(recheckPrunable(old, { ...old, created: new Date(now).toISOString() }, options).skip).toMatch(
            /replaced/,
        );
        const merged = recheckPrunable(
            old,
            { ...old },
            { now, ttlMs: 1000 * HOUR, prStates: new Map([['#7', 'MERGED']]) },
        );
        expect(merged).toEqual({ reason: 'PR #7 is merged' });
        expect(recheckPrunable(old, { ...old }, { now, ttlMs: 1000 * HOUR }).skip).toMatch(/no longer due/);
    });

    it('gives every record an identity of its own', () => {
        expect(old.id).toMatch(/^[\w-]{12}$/);
        expect(makeRecord({ ...old, id: undefined }).id).not.toBe(old.id);
        expect(makeRecord({ ...old }).id).toBe(old.id);
    });
});

describe('output and answers from the branch', () => {
    it('keeps at most the cap of a build’s output', () => {
        const kept: Buffer[] = [];
        const write = cappedWriter((chunk) => kept.push(chunk), 10, '[cut]');
        write(Buffer.from('12345'));
        write(Buffer.from('67890abc'));
        write(Buffer.from('more'));
        expect(Buffer.concat(kept).toString()).toBe('1234567890[cut]');
    });

    it('reads at most 4 MB of a preview’s answer', async () => {
        expect(await readJson(new Response('{"ok":true}'))).toEqual({ ok: true });
        expect(await readJson(new Response('x'.repeat(100)), 10)).toEqual({});
        expect(await readJson(new Response('not json'))).toEqual({});
    });
});

describe('the kernel lock', () => {
    let dir = '';
    afterEach(() => {
        if (dir) {
            rmSync(dir, { recursive: true, force: true });
            dir = '';
        }
    });

    it('is never held twice at once', async () => {
        dir = mkdtempSync(join(tmpdir(), 'preview-lock-'));
        const file = join(dir, 'lock');
        let holders = 0;
        let most = 0;
        let waits = 0;
        const one = async () => {
            const lock = await acquireLock(file, { onWait: () => waits++ });
            holders++;
            most = Math.max(most, holders);
            await new Promise((resolve) => setTimeout(resolve, 30));
            holders--;
            await lock.release();
        };
        await Promise.all(Array.from({ length: 6 }, one));
        expect(most).toBe(1);
        expect(waits).toBeGreaterThan(0);
    }, 20_000);

    it('goes to a waiting command when its holder is killed with -9', async () => {
        dir = mkdtempSync(join(tmpdir(), 'preview-lock-'));
        const file = join(dir, 'lock');
        const lockModule = join(import.meta.dirname, '..', 'scripts', 'preview', 'lock.mjs');
        const holder = spawn(process.execPath, [
            '--input-type=module',
            '-e',
            `const { acquireLock } = await import(${JSON.stringify(lockModule)}); await acquireLock(${JSON.stringify(file)}); console.log('held'); setInterval(() => {}, 1000);`,
        ]);
        await new Promise<void>((resolve) =>
            holder.stdout.on('data', (chunk) => String(chunk).includes('held') && resolve()),
        );
        let waited = false;
        let got = false;
        const taking = acquireLock(file, { onWait: () => (waited = true) }).then((lock) => {
            got = true;
            return lock;
        });
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(waited).toBe(true);
        expect(got).toBe(false);
        holder.kill('SIGKILL');
        const lock = await taking;
        expect(got).toBe(true);
        await lock.release();
    }, 20_000);

    it('falls back to python3 when perl isn’t there, and gives up when neither is', async () => {
        dir = mkdtempSync(join(tmpdir(), 'preview-lock-'));
        const file = join(dir, 'lock');
        const [, python] = LOCK_HELPERS;
        if (spawnSync('python3', ['--version']).status === 0) {
            const lock = await acquireLock(file, { helpers: [['no-such-perl-here', ['-e', '']], python] });
            await lock.release();
        }
        await expect(acquireLock(file, { helpers: [['no-such-perl-here', []]] })).rejects.toThrow(
            /needs perl or python3/,
        );
    });
});

describe('ls states', () => {
    it('shows a lingering build or tool preparation as busy', () => {
        const states = previewStates(
            [
                'pr-7\tsocio-preview-run-pr-7\trunning',
                'pr-7\tsocio-preview-build-pr-7\trunning',
                'feat\tsocio-preview-build-feat\trunning',
                'feat\tsocio-preview-tools-abc\trunning',
                'old\tsocio-preview-run-old\texited',
                'old\tsomething-else\tcreated',
                '',
            ].join('\n'),
        );
        expect(states.get('pr-7')).toBe('running, busy (build)');
        expect(states.get('feat')).toBe('busy (build), busy (tools)');
        expect(states.get('old')).toBe('exited, busy (other)');
        expect(states.has('')).toBe(false);
    });

    it('labels build and tool containers as the preview’s too', () => {
        const settings = loadSettings({});
        const build = buildArgs({ name: 'pr-7', user: '1:1', image: NODE_IMAGE, settings, commit: 'c', mounts: [] });
        expect(build).toContain('sh.socio.preview=pr-7');
        expect(build).toContain('sh.socio.preview.build=pr-7');
        const tools = toolsArgs({
            key: 'k1',
            preview: 'pr-7',
            user: '1:1',
            image: NODE_IMAGE,
            staging: '/s',
            spec: 'pnpm@1.2.3',
        });
        expect(tools).toContain('sh.socio.preview=pr-7');
        expect(tools).toContain('sh.socio.preview.tools=k1');
    });
});

describe('the preview’s writable paths and readable build', () => {
    it('puts every path the preview writes on its data volume', () => {
        const env = previewEnv('https://preview-x.example.com');
        for (const [key, value] of Object.entries(env)) {
            if (/(_DIR|_PATH|^HOME|^TMPDIR)$/.test(key)) {
                expect(value.startsWith(`${PREVIEW_HOME}/`) || value === PREVIEW_HOME, key).toBe(true);
            }
        }
        expect(env.BACKUP_DIR).toBe('/home/node/backups');
    });

    it('sets every *_DIR or *_PATH whose server default is relative to the read-only /app', () => {
        const env = previewEnv('https://preview-x.example.com');
        const relative = new Set<string>();
        const walk = (dir: string) => {
            for (const entry of readdirSync(dir, { withFileTypes: true })) {
                const path = join(dir, entry.name);
                if (entry.isDirectory()) {
                    walk(path);
                } else if (entry.name.endsWith('.ts')) {
                    const text = readFileSync(path, 'utf8');
                    const found = text.matchAll(
                        /env\.([A-Z][A-Z0-9_]*(?:_DIR|_PATH))(?:\?\.trim\(\))?\s*(?:\?\?|\|\|)\s*'([^'/][^']*)'/g,
                    );
                    for (const [, key] of found) {
                        relative.add(key);
                    }
                }
            }
        };
        walk(join(import.meta.dirname, '..', 'src', 'server'));
        expect([...relative].sort()).toContain('BACKUP_DIR');
        // Folders the build made, which the server only reads: right where they are, in /app.
        const builtReadOnly = new Set(['I18N_BUILD_DIR', 'WEB_BUILD_DIR']);
        for (const key of relative) {
            if (!builtReadOnly.has(key)) {
                expect(env[key], `${key} has a relative default under /app`).toBeDefined();
            }
        }
    });

    it('makes a build readable by the preview’s uid without following links', () => {
        const dir = mkdtempSync(join(tmpdir(), 'preview-readable-'));
        try {
            const app = join(dir, 'app');
            mkdirSync(join(app, 'dist'), { recursive: true, mode: 0o700 });
            chmodSync(app, 0o700);
            writeFileSync(join(app, 'dist', 'index.js'), 'x', { mode: 0o600 });
            writeFileSync(join(app, 'run.sh'), 'x', { mode: 0o700 });
            writeFileSync(join(dir, 'outside'), 'secret', { mode: 0o600 });
            symlinkSync(join(dir, 'outside'), join(app, 'link'));
            makeReadable(app);
            const mode = (path: string) => statSync(path).mode & 0o777;
            expect(mode(app)).toBe(0o755);
            expect(mode(join(app, 'dist'))).toBe(0o755);
            expect(mode(join(app, 'dist', 'index.js'))).toBe(0o644);
            expect(mode(join(app, 'run.sh'))).toBe(0o755);
            expect(mode(join(dir, 'outside'))).toBe(0o600);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('GitHub repositories', () => {
    it('reads owner/name from a remote URL, and nothing else', () => {
        expect(githubRepo('https://github.com/erden-sh/socio.git')).toBe('erden-sh/socio');
        expect(githubRepo('https://github.com/erden-sh/socio')).toBe('erden-sh/socio');
        expect(githubRepo('git@github.com:erden-sh/socio.git')).toBe('erden-sh/socio');
        expect(githubRepo('ssh://git@github.com/erden-sh/socio.git')).toBe('erden-sh/socio');
        expect(githubRepo('https://gitlab.example.com/a/b.git')).toBeUndefined();
        expect(githubRepo('https://github.com/a/b/c')).toBeUndefined();
        expect(githubRepo('https://github.com/../b')).toBeUndefined();
        expect(githubRepo('/srv/repo')).toBeUndefined();
    });

    it('keys PR states by repository and number', () => {
        expect(prKey({ repo: 'a/b', pr: 7 })).toBe('a/b#7');
        expect(prKey({ pr: 7 })).toBe('#7');
    });
});
