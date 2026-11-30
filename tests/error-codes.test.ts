// API error codes (docs/I18N.md, "Error codes"): the ratchet that makes new
// error answers carry a code (scripts/check-error-codes.mjs), the inventory of
// the codes from before, the `errors` dictionary they and the new ones need,
// and params kept out of anything that prints an error.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';

import { API } from 'typescript/sync';
import { afterAll, describe, expect, it } from 'vitest';

import { errorBody, errorParamsOf, withErrorParams } from '@socio/foundation/http/error-body';
import { ERROR_CODE, errorKey, PLURAL_SUFFIX, readApiErrorBody } from '@socio/shared/api-error';
import { EXISTING_ERROR_CODES } from '@socio/shared/api-error-codes';

import {
    baselineProblems,
    countsOf,
    formatBaseline,
    historyProblems,
    readBaseline,
    referenceBaseline,
    scan,
    uncodedAnswers,
} from '../scripts/check-error-codes.mjs';
import { IssueError } from '../src/server/issues/contract.js';
import { issueFailure } from '../src/server/issues/errors.js';

const root = join(import.meta.dirname, '..');
const read = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf8')) as Record<string, unknown>;

/** A dictionary's keys as dotted paths. */
const keysOf = (tree: Record<string, unknown>, prefix = ''): string[] =>
    Object.entries(tree).flatMap(([key, value]) =>
        value && typeof value === 'object'
            ? keysOf(value as Record<string, unknown>, `${prefix}${key}.`)
            : [`${prefix}${key}`],
    );

/**
 * Features whose every error answer has a code, like Issues': the folders (or
 * single files, for the shared glue) that send their codes.
 */
const MOVED: Readonly<Record<string, readonly string[]>> = {
    ask: ['src/server/ask'],
    'chat-name-suggestions': ['src/server/chat-name-suggestions'],
    classify: ['src/server/classify'],
    dataspace: [
        'src/server/dataspace',
        'packages/foundation/src/dataspace',
        'src/server/composition/http/dataspace.ts',
    ],
    learning: ['src/server/learning'],
    media: ['src/server/media'],
    memory: ['src/server/memory'],
    operations: ['src/server/operations'],
    pages: ['src/server/pages', 'packages/foundation/src/pages'],
    bundle: ['src/server/bundle'],
    flags: ['src/server/flags', 'packages/foundation/src/flags'],
    operator: ['src/server/operator'],
    updates: ['src/server/updates'],
    web: ['src/server/web'],
    // The shared HTTP glue: the guards, the fallbacks and composition's routes.
    access: ['packages/foundation/src/http/guards.ts'],
    api: ['src/server/web/mount.ts', 'src/server/operator/operator-routes.ts'],
    http: [
        'packages/foundation/src/http/network-trust.ts',
        'src/server/composition/http/edge.ts',
        'src/server/composition/http/dataspace.ts',
        'src/server/composition/http/plugins.ts',
    ],
    backup: ['src/server/composition/http/backup.ts'],
    settings: ['src/server/composition/http/settings.ts'],
    tasks: ['src/server/composition/http/turns.ts'],
    turns: ['src/server/composition/app/turns.ts', 'packages/shared/src/media/refs.ts'],
    plugins: ['src/server/plugins', 'src/server/composition/http/plugins.ts'],
    'service-accounts': ['src/server/service-accounts', 'src/server/composition/http/service-accounts.ts'],
    apps: ['src/server/apps'],
    skills: ['src/server/skills'],
    mcp: ['src/server/mcp'],
    github: ['src/server/github'],
    gateway: ['src/server/gateway'],
    coding: ['src/server/coding'],
    computers: ['src/server/computers'],
    agents: ['src/server/agents'],
    souls: ['src/server/souls'],
    context: ['src/server/context'],
    inference: ['src/server/inference'],
    // Sign-in and accounts: Socio's own answers (Better Auth's own codes pass through as they are).
    auth: ['src/server/auth', 'src/server/composition/http/auth.ts'],
};

/**
 * Literals in a moved folder that look like its codes but aren't: GitHub's
 * stored settings rows (`github/settings.ts`).
 */
const NOT_CODES = new Set(['github.app', 'github.installation', 'github.repository', 'github.flow']);

/** Whether `file` is `entry` or under it. */
const within = (file: string, entry: string) => file === entry || file.startsWith(`${entry}/`);

/**
 * Inference's one answer left in English alone: a ChatGPT sign-in's failure,
 * whose words come from the requests to the provider (`chatgpt-kind.ts`),
 * which this batch doesn't touch.
 */
const LEFT_IN_INFERENCE = new Set(['src/server/inference/routes.ts']);

const sourceFiles = (dir: string): string[] =>
    statSync(dir).isFile()
        ? [dir]
        : readdirSync(dir).flatMap((name) => {
              const path = join(dir, name);
              if (statSync(path).isDirectory()) {
                  return name === 'node_modules' ? [] : sourceFiles(path);
              }
              return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
          });

describe('the ratchet on the real tree', () => {
    const found = scan(root);

    it('matches its baseline both ways', () => {
        expect(baselineProblems(found, readBaseline(root))).toEqual([]);
    });

    it('keeps the baseline file as the guard writes it', () => {
        expect(readFileSync(join(root, 'scripts/error-code-baseline.json'), 'utf8')).toBe(
            formatBaseline(countsOf(found)),
        );
    });

    it("raises nothing above main's baseline", (context) => {
        const reference = referenceBaseline(root);
        if (!reference.baseline) {
            context.skip(reference.skip);
            return;
        }
        expect(historyProblems(readBaseline(root), reference.baseline)).toEqual([]);
    });

    it('leaves no uncoded answer in Issues', () => {
        expect([...found.keys()].filter((file) => file.startsWith('src/server/issues/'))).toEqual([]);
    });

    it.each(Object.entries(MOVED))('leaves no uncoded answer in %s', (_feature, folders) => {
        expect(
            [...found.keys()].filter(
                (file) => folders.some((folder) => within(file, folder)) && !LEFT_IN_INFERENCE.has(file),
            ),
        ).toEqual([]);
    });
});

describe('the ratchet on planted code', () => {
    const api = new API({ cwd: root });
    afterAll(() => api.close());
    const lines = (text: string) => uncodedAnswers(api, join(root, 'planted.ts'), text);

    it('finds an answer with an error and no code, wherever the json call is', () => {
        expect(
            lines(
                [
                    "c.json({ error: 'No.' }, 400);",
                    'ctx.json({ error: message } satisfies Body, 403);',
                    "Response.json({ 'error': 'No.' }, { status: 409 });",
                    'c.json(({ error } as const), 400);',
                ].join('\n'),
            ),
        ).toEqual([1, 2, 3, 4]);
    });

    it('passes an answer with a code, a nested error shape and other bodies', () => {
        expect(
            lines(
                [
                    "c.json({ error: 'No.', code: 'issues.no' }, 400);",
                    'c.json({ error, code }, 400);',
                    "json(400, { error: { type: 'x', code: 'y', message: 'z' } });",
                    "c.json({ error: { type: 'x', message: 'z' } }, 400);",
                    'c.json({ ok: true });',
                    'c.json(body, 400);',
                ].join('\n'),
            ),
        ).toEqual([]);
    });

    it('counts a spread as no code: the guard cannot see into it', () => {
        expect(lines("c.json({ ...view, error: 'No.' }, 401);")).toEqual([1]);
    });

    it('fails a file above, below or missing from the baseline', () => {
        const found = new Map([
            ['a.ts', [1, 2]],
            ['b.ts', [3]],
        ]);
        expect(baselineProblems(found, { files: { 'a.ts': 1, 'c.ts': 2 } })).toEqual([
            expect.stringContaining("a.ts: 2 error answers without a code (lines 1, 2), above the baseline's 1"),
            expect.stringContaining("b.ts: 1 error answers without a code (lines 3), above the baseline's 0"),
            expect.stringContaining("c.ts: 0 error answers without a code, below the baseline's 2"),
        ]);
    });

    it("holds the change's baseline to main's: no file higher, none new, no higher total", () => {
        expect(historyProblems({ files: { 'a.ts': 2 } }, { files: { 'a.ts': 3 } })).toEqual([]);
        expect(historyProblems({ files: { 'a.ts': 4, 'n.ts': 1 } }, { files: { 'a.ts': 3, 'b.ts': 9 } })).toEqual([
            expect.stringContaining('a.ts: 4 in the baseline, above main'),
            expect.stringContaining("n.ts: in the baseline, but main's doesn't list it"),
        ]);
        expect(historyProblems({ files: { 'a.ts': 1, 'b.ts': 3 } }, { files: { 'a.ts': 3, 'b.ts': 3 } })).toEqual([]);
    });
});

describe('the codes from before', () => {
    const server = [join(root, 'src/server'), join(root, 'packages/shared/src'), join(root, 'packages/foundation/src')]
        .flatMap(sourceFiles)
        .filter((file) => !file.endsWith('api-error-codes.ts'))
        .map((file) => readFileSync(file, 'utf8'))
        .join('\n');

    it('are each still in the source, byte for byte, and listed once', () => {
        expect(new Set(EXISTING_ERROR_CODES).size).toBe(EXISTING_ERROR_CODES.length);
        expect(EXISTING_ERROR_CODES.filter((code) => !server.includes(`'${code}'`))).toEqual([]);
    });

    it('include the ones installed apps compare', () => {
        for (const code of ['client_update_required', 'draining', 'session_ended', 'device_revoked', 'too_many']) {
            expect(EXISTING_ERROR_CODES).toContain(code);
        }
    });
});

describe('the errors namespace', () => {
    const english = keysOf(read('packages/i18n/locales/en-US/errors.json'));
    const notes = Object.keys(read('packages/i18n/notes/errors.json'));

    it('has a key for every code from before, by its id or its listed exception', () => {
        expect(EXISTING_ERROR_CODES.map(errorKey).filter((key) => !english.includes(key))).toEqual([]);
    });

    it('has no top-level key that is not a code from before', () => {
        const aliases = new Set<string>(EXISTING_ERROR_CODES.map(errorKey));
        expect(english.filter((key) => !key.includes('.') && !aliases.has(key))).toEqual([]);
    });

    it('names new codes <feature>.<reason>, never ending in a plural form', () => {
        const named = english.filter((key) => key.includes('.'));
        expect(named.filter((key) => !ERROR_CODE.test(key) || PLURAL_SUFFIX.test(key))).toEqual([]);
        expect(english.filter((key) => PLURAL_SUFFIX.test(key))).toEqual([]);
    });

    it('has a note for every key', () => {
        expect(english.filter((key) => !notes.includes(key))).toEqual([]);
    });

    it('has the words for every code Issues sends, and no Issues key nothing sends', () => {
        const issues = [join(root, 'src/server/issues'), join(root, 'packages/foundation/src/issues')]
            .flatMap(sourceFiles)
            .map((file) => readFileSync(file, 'utf8'))
            .join('\n');
        const sent = new Set([...issues.matchAll(/'(issues\.[a-z_]+)'/g)].map((match) => match[1]));
        const keyed = new Set(english.filter((key) => key.startsWith('issues.')));
        expect([...sent].filter((code) => !keyed.has(code))).toEqual([]);
        expect([...keyed].filter((code) => !sent.has(code))).toEqual([]);
    });

    it.each(Object.entries(MOVED))(
        'has the words for every code %s sends, and no key of its that nothing sends',
        (feature, folders) => {
            const source = folders
                .flatMap((folder) => sourceFiles(join(root, folder)))
                .map((file) => readFileSync(file, 'utf8'))
                .join('\n');
            const sent = new Set(
                [...source.matchAll(new RegExp(`'(${feature}\\.[a-z_]+)'`, 'g'))]
                    .map((match) => match[1])
                    .filter((code) => !NOT_CODES.has(code)),
            );
            const keyed = new Set(english.filter((key) => key.startsWith(`${feature}.`)));
            expect(sent.size).toBeGreaterThan(0);
            expect([...sent].filter((code) => !keyed.has(code))).toEqual([]);
            expect([...keyed].filter((code) => !sent.has(code))).toEqual([]);
        },
    );
});

describe('params', () => {
    const secret = 'Payroll export (Ada)';

    it('reach the answer and nothing that prints or copies the error', () => {
        const error = new IssueError(`Unknown component: ${secret}.`, 400, 'issues.component_unknown', {
            component: secret,
        });
        const failure = issueFailure(error);
        for (const one of [error, failure]) {
            expect(errorParamsOf(one)).toEqual({ component: secret });
            expect(JSON.stringify(one)).not.toContain('component":');
            expect(inspect(one, { depth: 5 })).not.toContain(`component: '${secret}'`);
            expect(JSON.stringify({ ...one })).not.toContain('component":');
            expect(JSON.stringify(structuredClone(one))).not.toContain('component":');
        }
        expect(errorBody(failure.message, failure.code!, errorParamsOf(failure))).toEqual({
            error: `Unknown component: ${secret}.`,
            code: 'issues.component_unknown',
            params: { component: secret },
        });
    });

    it('leave a body without params when there are none', () => {
        expect(errorBody('No.', 'issues.no')).toEqual({ error: 'No.', code: 'issues.no' });
        expect(errorBody('No.', 'issues.no', {})).toEqual({ error: 'No.', code: 'issues.no' });
        expect(errorParamsOf(withErrorParams(new Error('x'), undefined))).toBeUndefined();
    });

    it('are read by clients only in their shape, else dropped so the English shows', () => {
        expect(
            readApiErrorBody({
                error: 'There is no CB-2.',
                code: 'issues.blocker_not_found',
                params: { issue: 'CB-2' },
            }),
        ).toEqual({
            error: 'There is no CB-2.',
            code: 'issues.blocker_not_found',
            params: { issue: 'CB-2' },
        });
        expect(readApiErrorBody({ error: 'x', code: 'a.b', params: { issue: { nested: true } } })).toEqual({
            error: 'x',
            code: 'a.b',
            paramsRejected: true,
        });
        expect(readApiErrorBody({ error: 'x', code: 'a.b', params: { lng: 'x'.repeat(501) } })).toEqual({
            error: 'x',
            code: 'a.b',
            paramsRejected: true,
        });
        expect(readApiErrorBody({ error: 'x', code: 'a.b', params: {} })).toEqual({ error: 'x', code: 'a.b' });
        expect(readApiErrorBody({ error: 'x', params: { issue: 'CB-2' } })).toEqual({ error: 'x' });
        expect(readApiErrorBody({ code: 'a.b' })).toBeUndefined();
        expect(readApiErrorBody('Bad gateway')).toBeUndefined();
    });
});

// The guard's command line, as CI and people run it.
it('runs from the command line', () => {
    const dir = mkdtempSync(join(tmpdir(), 'error-codes-'));
    try {
        const out = execFileSync(process.execPath, [join(root, 'scripts/check-error-codes.mjs')], {
            cwd: dir,
            encoding: 'utf8',
        });
        expect(out).toContain('error codes passed');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
