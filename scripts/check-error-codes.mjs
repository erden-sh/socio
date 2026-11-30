#!/usr/bin/env node
// API errors carry a code (docs/I18N.md, "Error codes"): the web translates
// `errors:<code>` and falls back to the English `error`. This guard finds each
// error answer without one, so the number only falls while the features move
// over, one pull request each.
//
// An error answer is a `.json(...)` call (`c.json`, `ctx.json`,
// `Response.json`) whose first argument is an object literal with an `error`
// property that isn't itself an object (the OpenAI- and Gemini-shaped
// `{ error: { type, code, message } }` of the gateway are other APIs' shapes).
// It carries a code when the literal has a `code` property. A spread doesn't
// count: the guard can't see what it holds. Read with TypeScript's own parser
// (`typescript/sync`), as scripts/check-feature-boundaries.mjs reads imports.
//
// The answers without a code today are recorded by file, with their count, in
// scripts/error-code-baseline.json. The guard fails a file above its count (a
// new uncoded answer), a file below it (the baseline is stale: rewrite it with
// `--write`, so the number can't creep back), and a file it doesn't list. The
// baseline is also held against the one at the merge base with origin/main
// (referenceBaseline), so a change can't raise a count by editing the file:
// no file's count above main's, no file main didn't list, and no higher total.
// In CI's copy, which has no .git, that comparison is skipped; the counts in
// the file are still held both ways.
//
// What it doesn't see: an error body built elsewhere and passed in as a
// variable (`c.json(body, 400)`), `new Response(JSON.stringify(...))`, and
// a helper that answers for its callers. Review covers those; a helper that
// takes the code as an argument is the way to write one.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { SyntaxKind } from 'typescript/ast';
import { API } from 'typescript/sync';

/** Where the server's answers are written: the features and their base layer. */
export const ROOTS = ['src/server', 'packages/foundation/src'];
export const BASELINE = 'scripts/error-code-baseline.json';

const MODULE = /\.(?:[cm]?ts|tsx)$/;
const SKIPPED = /\.test\.[cm]?tsx?$|\.d\.[cm]?ts$/;

const filesUnder = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
            return entry.name === 'node_modules' ? [] : filesUnder(path);
        }
        return MODULE.test(entry.name) && !SKIPPED.test(entry.name) ? [path] : [];
    });

const WRAPPERS = new Set([
    SyntaxKind.ParenthesizedExpression,
    SyntaxKind.AsExpression,
    SyntaxKind.SatisfiesExpression,
    SyntaxKind.NonNullExpression,
    SyntaxKind.TypeAssertionExpression,
]);
const unwrap = (node) => {
    let inner = node;
    while (inner && WRAPPERS.has(inner.kind)) {
        inner = inner.expression;
    }
    return inner;
};

/** A property's name, when it is a plain one (`error`, `'error'`). */
const nameOf = (property) => {
    const name = property.name;
    if (name?.kind === SyntaxKind.Identifier || name?.kind === SyntaxKind.StringLiteral) {
        return name.text;
    }
    return undefined;
};

/** Each uncoded error answer in one file's text, as its line numbers. */
export function uncodedAnswers(api, path, text) {
    const lease = api.createSourceFile(path, text);
    const lines = [];
    try {
        const { sourceFile } = lease;
        const visit = (node) => {
            if (
                node.kind === SyntaxKind.CallExpression &&
                node.expression?.kind === SyntaxKind.PropertyAccessExpression &&
                node.expression.name?.text === 'json'
            ) {
                const body = unwrap(node.arguments?.[0]);
                if (body?.kind === SyntaxKind.ObjectLiteralExpression) {
                    const named = (wanted) => body.properties.find((property) => nameOf(property) === wanted);
                    const error = named('error');
                    const nested =
                        error?.kind === SyntaxKind.PropertyAssignment &&
                        unwrap(error.initializer)?.kind === SyntaxKind.ObjectLiteralExpression;
                    if (error && !nested && !named('code')) {
                        lines.push(sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1);
                    }
                }
            }
            node.forEachChild(visit);
        };
        sourceFile.forEachChild(visit);
    } finally {
        lease.dispose();
    }
    return lines;
}

/** Every file under ROOTS with uncoded error answers: path from the root → their lines. */
export function scan(root) {
    const api = new API({ cwd: resolve(root) });
    const found = new Map();
    try {
        for (const top of ROOTS) {
            const dir = join(root, top);
            if (!existsSync(dir)) {
                continue;
            }
            for (const path of filesUnder(dir).sort()) {
                const lines = uncodedAnswers(api, path, readFileSync(path, 'utf8'));
                if (lines.length) {
                    found.set(relative(root, path).replaceAll(sep, '/'), lines);
                }
            }
        }
    } finally {
        api.close();
    }
    return found;
}

/** The counts a scan gives, by file. */
export const countsOf = (found) => Object.fromEntries([...found].map(([file, lines]) => [file, lines.length]));

/** A baseline as the file holds it, checked for shape: `{ files: { path: count } }`. */
export function parseBaseline(text, where) {
    const baseline = JSON.parse(text);
    const files = baseline?.files;
    const shaped =
        files &&
        typeof files === 'object' &&
        !Array.isArray(files) &&
        Object.values(files).every((count) => Number.isInteger(count) && count > 0);
    if (!shaped) {
        throw new Error(`${where}: not an error code baseline ({ files: { "<path>": <count above 0> } })`);
    }
    return { files: { ...files } };
}

export const totalOf = (baseline) => Object.values(baseline.files).reduce((sum, count) => sum + count, 0);

/** The baseline file as it is written: sorted, with its total. */
export function formatBaseline(counts) {
    const files = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)));
    const body = {
        $comment:
            'Error answers without a code, by file (scripts/check-error-codes.mjs). Written by `node scripts/check-error-codes.mjs --write`. Counts only fall.',
        total: totalOf({ files }),
        files,
    };
    return `${JSON.stringify(body, null, 4)}\n`;
}

/** The scan against the change's own baseline: both ways, so the file stays exact. */
export function baselineProblems(found, baseline) {
    const problems = [];
    for (const [file, lines] of found) {
        const allowed = baseline.files[file] ?? 0;
        if (lines.length > allowed) {
            problems.push(
                `${file}: ${lines.length} error answers without a code (lines ${lines.join(', ')}), above the baseline's ${allowed}: give each new one a code (docs/I18N.md, "Error codes")`,
            );
        }
    }
    for (const [file, allowed] of Object.entries(baseline.files)) {
        const now = found.get(file)?.length ?? 0;
        if (now < allowed) {
            problems.push(
                `${file}: ${now} error answers without a code, below the baseline's ${allowed}: run node scripts/check-error-codes.mjs --write`,
            );
        }
    }
    return problems;
}

/** The change's baseline against main's: no file higher, none new, no higher total. */
export function historyProblems(baseline, reference) {
    const problems = [];
    for (const [file, count] of Object.entries(baseline.files)) {
        const before = reference.files[file];
        if (before === undefined) {
            problems.push(`${file}: in the baseline, but main's doesn't list it: give its error answers codes`);
        } else if (count > before) {
            problems.push(`${file}: ${count} in the baseline, above main's ${before}`);
        }
    }
    if (totalOf(baseline) > totalOf(reference)) {
        problems.push(`the baseline's total is ${totalOf(baseline)}, above main's ${totalOf(reference)}`);
    }
    return problems;
}

const git = (root, args) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/**
 * main's baseline, at `git merge-base HEAD origin/main`: `{ baseline, from }`,
 * or `{ skip }` with the reason (no .git, as in CI's copy; no origin/main; a
 * merge base from before the baseline).
 */
export function referenceBaseline(root) {
    if (!existsSync(join(root, '.git'))) {
        return { skip: 'no .git here (CI holds the counts in the file both ways)' };
    }
    let base;
    try {
        base = git(root, ['merge-base', 'HEAD', 'origin/main']).trim();
    } catch {
        return { skip: 'no origin/main here to find the merge base with (git fetch origin main)' };
    }
    try {
        git(root, ['cat-file', '-e', `${base}:${BASELINE}`]);
    } catch {
        return { skip: `the merge base ${base.slice(0, 12)} has no ${BASELINE}` };
    }
    const text = git(root, ['cat-file', 'blob', `${base}:${BASELINE}`]);
    return { baseline: parseBaseline(text, `${base}:${BASELINE}`), from: `merge base ${base.slice(0, 12)}` };
}

export const readBaseline = (root) => parseBaseline(readFileSync(join(root, BASELINE), 'utf8'), BASELINE);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const root = resolve(import.meta.dirname, '..');
    const found = scan(root);
    if (process.argv.includes('--write')) {
        writeFileSync(join(root, BASELINE), formatBaseline(countsOf(found)));
    }
    const baseline = readBaseline(root);
    console.log(
        `${[...found.values()].reduce((sum, lines) => sum + lines.length, 0)} error answers without a code in ${found.size} files; the baseline allows ${totalOf(baseline)}`,
    );
    const problems = baselineProblems(found, baseline);
    const reference = referenceBaseline(root);
    if (reference.baseline) {
        problems.push(...historyProblems(baseline, reference.baseline));
    } else {
        console.log(`not held against main: ${reference.skip}`);
    }
    if (problems.length) {
        console.error(problems.join('\n'));
        process.exit(1);
    }
    console.log('error codes passed');
}
