import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
    buildImageFrom,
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
// Docker, git or network. The command itself was tried by hand on Linux;
// CI doesn't run Docker for it.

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

    it('puts the public URL first in APP_ORIGIN and keeps the local one', () => {
        expect(previewOrigins({ host: 'localhost', port: 47100 })).toEqual({
            url: 'http://localhost:47100',
            local: 'http://localhost:47100',
            appOrigin: 'http://localhost:47100',
        });
        expect(previewOrigins({ host: 'devbox', port: 47101, publicUrl: 'https://preview-pr-7.example.com/' })).toEqual(
            {
                url: 'https://preview-pr-7.example.com',
                local: 'http://devbox:47101',
                appOrigin: 'https://preview-pr-7.example.com,http://devbox:47101',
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
