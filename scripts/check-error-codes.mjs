#!/usr/bin/env node
// API errors carry a code (docs/I18N.md, "Error codes"): the web translates
// it from its feature's namespace (`auth.consent_expired` is
// `errors.auth:consent_expired`, a code from before is in `errors.common`)
// and falls back to the English `error`. This guard finds each error answer
// without one and fails on it; tests/error-codes.test.ts holds each feature's
// codes to their en-US words and notes in that namespace.
//
// An error answer is a `.json(...)` call (`c.json`, `ctx.json`,
// `Response.json`) whose first argument is an object literal with an `error`
// property that isn't itself an object (the OpenAI- and Gemini-shaped
// `{ error: { type, code, message } }` of the gateway are other APIs' shapes).
// It carries a code when the literal has a `code` property. A spread doesn't
// count: the guard can't see what it holds. Read with TypeScript's own parser
// (`typescript/sync`), as scripts/check-feature-boundaries.mjs reads imports.
//
// Every feature has moved over, so there is no baseline any more: any error
// answer without a code fails, wherever it is under ROOTS. There is no
// allowlist either; an answer that truly can't carry a code (another
// protocol's error shape) should be written in that protocol's shape, which
// this guard doesn't count (a nested `error` object), or passed through as
// the response it is, as the OAuth endpoints are (better-auth.ts).
//
// What it doesn't see: an error body built elsewhere and passed in as a
// variable (`c.json(body, 400)`), `new Response(JSON.stringify(...))`, and
// a helper that answers for its callers. Review covers those; a helper that
// takes the code as an argument is the way to write one.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { SyntaxKind } from 'typescript/ast';
import { API } from 'typescript/sync';

/** Where the server's answers are written: the features and their base layer. */
export const ROOTS = ['src/server', 'packages/foundation/src'];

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

/** One line per uncoded answer: where it is and what to do. */
export function problemsOf(found) {
    return [...found].flatMap(([file, lines]) =>
        lines.map(
            (line) => `${file}:${line}: an error answer without a code: give it one (docs/I18N.md, "Error codes")`,
        ),
    );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    // The tree to check: this checkout, or the one named (the tests plant one).
    const root = resolve(process.argv[2] ?? join(import.meta.dirname, '..'));
    const problems = problemsOf(scan(root));
    if (problems.length) {
        console.error(problems.join('\n'));
        console.error(`${problems.length} error answers without a code`);
        process.exit(1);
    }
    console.log('error codes passed: every error answer has a code');
}
