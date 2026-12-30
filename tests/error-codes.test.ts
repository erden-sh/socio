// API error codes (docs/I18N.md, "Error codes"): the ratchet that makes new
// error answers carry a code (scripts/check-error-codes.mjs), the inventory of
// the codes from before, the error messages they and the new ones need (one
// namespace per feature, `errors.<feature>`, and `errors.common`),
// and params kept out of anything that prints an error.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';

import { API } from 'typescript/sync';
import { afterAll, describe, expect, it } from 'vitest';

import { errorBody, errorParamsOf, withErrorParams } from '@socio/foundation/http/error-body';
import {
    COMMON_ERRORS,
    ERROR_CODE,
    errorEntry,
    errorKey,
    PLURAL_SUFFIX,
    readApiErrorBody,
} from '@socio/shared/api-error';
import { EXISTING_ERROR_CODES } from '@socio/shared/api-error-codes';

import { problemsOf, scan, uncodedAnswers } from '../scripts/check-error-codes.mjs';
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
    erden: ['src/server/erden', 'packages/shared/src/erden/api.ts'],
    media: ['src/server/media'],
    memory: ['src/server/memory'],
    metrics: ['src/server/metrics', 'packages/shared/src/metrics/api.ts'],
    operations: ['src/server/operations', 'packages/foundation/src/operations'],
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
        'src/server/composition/http/metrics.ts',
    ],
    backup: ['src/server/composition/http/backup.ts'],
    settings: ['src/server/composition/http/settings.ts'],
    tasks: ['src/server/composition/http/turns.ts'],
    turns: ['src/server/composition/app/turns.ts', 'packages/shared/src/media/refs.ts'],
    plugins: [
        'src/server/plugins',
        'src/server/composition/http/plugins.ts',
        // A plugin page's data queries (step 15): the codes the dashboards route answers.
        'packages/shared/src/plugins/plugin-query.ts',
        // A plugin's pages that show a dataset view (factory-292): the page view route's codes.
        'packages/shared/src/plugins/plugin-pages.ts',
    ],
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
    // The last ones: the Cloud connection, Docs, Domains, the admin's socios
    // (`dots`) and the dictionaries' files (`i18n`).
    cloud: ['src/server/cloud'],
    docs: ['src/server/docs'],
    domains: ['src/server/domains'],
    dots: ['src/server/dots'],
    i18n: ['src/server/i18n'],
    // Sign-in and accounts: Socio's own answers (Better Auth's own codes pass through as they are).
    auth: ['src/server/auth', 'src/server/composition/http/auth.ts'],
};

/**
 * Better Auth's own codes the web translates (`auth.ba.<code>`): no code
 * Socio sends, but the client's list for the codes `/api/auth` passes on
 * from Better Auth (packages/client/src/i18n/better-auth-errors.ts, held to
 * these keys by tests/integration/better-auth-error-text.test.ts).
 */
const BETTER_AUTH_KEY = /^auth\.ba\.[a-z][a-z0-9_]*$/;

/**
 * Literals in a moved folder that look like its codes but aren't: GitHub's
 * stored settings rows (`github/settings.ts`), and the Cloud connection's
 * (`cloud/contract.ts`).
 */
const NOT_CODES = new Set(['github.app', 'github.installation', 'github.repository', 'github.flow', 'cloud.identity']);

/** Whether `file` is `entry` or under it. */
const within = (file: string, entry: string) => file === entry || file.startsWith(`${entry}/`);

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

    it('finds no error answer without a code anywhere', () => {
        expect(problemsOf(found)).toEqual([]);
    });

    it('has no baseline left to hold counts', () => {
        expect(() => statSync(join(root, 'scripts/error-code-baseline.json'))).toThrow();
    });

    it('leaves no uncoded answer in Issues', () => {
        expect([...found.keys()].filter((file) => file.startsWith('src/server/issues/'))).toEqual([]);
    });

    it.each(Object.entries(MOVED))('leaves no uncoded answer in %s', (_feature, folders) => {
        expect([...found.keys()].filter((file) => folders.some((folder) => within(file, folder)))).toEqual([]);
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

    it('fails every uncoded answer, by file and line, with no count to hide under', () => {
        const found = new Map([
            ['a.ts', [1, 2]],
            ['b.ts', [3]],
        ]);
        expect(problemsOf(found)).toEqual([
            expect.stringContaining('a.ts:1: an error answer without a code'),
            expect.stringContaining('a.ts:2: an error answer without a code'),
            expect.stringContaining('b.ts:3: an error answer without a code'),
        ]);
        expect(problemsOf(new Map())).toEqual([]);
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

/** The error namespaces' files in a folder, by namespace. */
const errorNamespaces = (dir: string) =>
    readdirSync(join(root, dir))
        .filter((name) => name.startsWith('errors.') && name.endsWith('.json'))
        .map((name) => name.slice(0, -'.json'.length));

/** A namespace's key as the full error key: `consent_expired` in `errors.auth` is `auth.consent_expired`. */
const fullKey = (ns: string, key: string) => {
    // The one whose codes start with another name than its own.
    const feature = ns === 'errors.workspace-vault' ? 'workspace-secrets' : ns.slice('errors.'.length);
    return ns === COMMON_ERRORS ? key : `${feature}.${key}`;
};

describe('the error messages, one namespace per feature', () => {
    const namespaces = errorNamespaces('packages/i18n/locales/en-US');
    const english = namespaces.flatMap((ns) =>
        keysOf(read(`packages/i18n/locales/en-US/${ns}.json`)).map((key) => fullKey(ns, key)),
    );
    const notes = errorNamespaces('packages/i18n/notes').flatMap((ns) =>
        Object.keys(read(`packages/i18n/notes/${ns}.json`)).map((key) => fullKey(ns, key)),
    );

    it('has no errors namespace left whole, and each key where errorEntry looks for it', () => {
        expect(() => statSync(join(root, 'packages/i18n/locales/en-US/errors.json'))).toThrow();
        expect(namespaces).toContain(COMMON_ERRORS);
        for (const ns of namespaces) {
            for (const key of keysOf(read(`packages/i18n/locales/en-US/${ns}.json`))) {
                expect(errorEntry(fullKey(ns, key)), `${ns}:${key}`).toEqual({ ns, key });
            }
        }
    });

    it('has a key for every code from before, by its id or its listed exception', () => {
        expect(EXISTING_ERROR_CODES.map(errorKey).filter((key) => !english.includes(key))).toEqual([]);
    });

    it('has no top-level key that is not a code from before', () => {
        const aliases = new Set<string>(EXISTING_ERROR_CODES.map(errorKey));
        expect(english.filter((key) => !key.includes('.') && !aliases.has(key))).toEqual([]);
    });

    it('names new codes <feature>.<reason>, never ending in a plural form', () => {
        const named = english.filter((key) => key.includes('.') && !BETTER_AUTH_KEY.test(key));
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
            const keyed = new Set(english.filter((key) => key.startsWith(`${feature}.`) && !BETTER_AUTH_KEY.test(key)));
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

// The guard's command line, as CI and people run it: it passes this tree, and
// fails a tree with one uncoded answer planted in it.
describe('the command line', () => {
    const script = join(root, 'scripts/check-error-codes.mjs');

    it('passes this tree', () => {
        const dir = mkdtempSync(join(tmpdir(), 'error-codes-'));
        try {
            const out = execFileSync(process.execPath, [script], { cwd: dir, encoding: 'utf8' });
            expect(out).toContain('error codes passed');
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('fails a tree with an uncoded answer, and passes it once the answer has a code', () => {
        const dir = mkdtempSync(join(tmpdir(), 'error-codes-'));
        try {
            const routes = join(dir, 'src/server/planted/routes.ts');
            mkdirSync(join(dir, 'src/server/planted'), { recursive: true });
            writeFileSync(routes, "export const no = (c: any) => c.json({ error: 'No.' }, 400);\n");
            let failure: { status?: number; stderr?: string } | undefined;
            try {
                execFileSync(process.execPath, [script, dir], { encoding: 'utf8', stdio: 'pipe' });
            } catch (error) {
                failure = error as { status?: number; stderr?: string };
            }
            expect(failure?.status).toBe(1);
            expect(failure?.stderr).toContain('src/server/planted/routes.ts:1: an error answer without a code');
            writeFileSync(routes, "export const no = (c: any) => c.json({ error: 'No.', code: 'planted.no' }, 400);\n");
            expect(execFileSync(process.execPath, [script, dir], { encoding: 'utf8' })).toContain('error codes passed');
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
