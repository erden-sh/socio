/**
 * JSON Patch (RFC 6902) over JSON Pointers (RFC 6901), for an agent's
 * `update_dashboard` (CB-452, step 14b): `add`, `remove`, `replace`,
 * `move`, `copy` and `test`, applied in order to a copy of the document.
 * Either every operation applies or none does: the first that can't
 * answers why, with its index, and the document is left as it was.
 *
 * Written here rather than taken from a library: it is small, and the
 * definitions it changes come from people and agents, so it reads only
 * a document's own keys and refuses `__proto__`, so a patch never
 * reaches or sets an object's prototype.
 */
import { z } from 'zod';

/** The most operations one patch may hold. */
export const PATCH_MAX_OPERATIONS = 500;

const pointer = z.string().max(2_000);
export const jsonPatchOperation = z.discriminatedUnion('op', [
    z.object({ op: z.literal('add'), path: pointer, value: z.unknown() }),
    z.object({ op: z.literal('remove'), path: pointer }),
    z.object({ op: z.literal('replace'), path: pointer, value: z.unknown() }),
    z.object({ op: z.literal('move'), from: pointer, path: pointer }),
    z.object({ op: z.literal('copy'), from: pointer, path: pointer }),
    z.object({ op: z.literal('test'), path: pointer, value: z.unknown() }),
]);
export type JsonPatchOperation = z.infer<typeof jsonPatchOperation>;
export const jsonPatch = z.array(jsonPatchOperation).min(1).max(PATCH_MAX_OPERATIONS);

/** Why a patch didn't apply: the operation's index and what was wrong. */
export class JsonPatchError extends Error {
    constructor(
        readonly index: number,
        message: string,
    ) {
        super(`Patch operation ${index}: ${message}`);
        this.name = 'JsonPatchError';
    }
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Container = Json[] | { [key: string]: Json };

/** A pointer's reference tokens, unescaped (`~1` is `/`, then `~0` is `~`). */
function tokensOf(path: string): string[] {
    if (path === '') {
        return [];
    }
    if (!path.startsWith('/')) {
        throw new Error(`"${path}" isn't a JSON Pointer: it must be empty or start with "/".`);
    }
    return path
        .slice(1)
        .split('/')
        .map((token) => {
            if (/~(?![01])/.test(token)) {
                throw new Error(`"${path}" has a "~" that isn't "~0" or "~1".`);
            }
            const key = token.replaceAll('~1', '/').replaceAll('~0', '~');
            if (key === '__proto__') {
                throw new Error(`"${path}" names "__proto__", which a patch may not reach.`);
            }
            return key;
        });
}

const isContainer = (value: unknown): value is Container => typeof value === 'object' && value !== null;

/** An array index: `0` or a number without leading zeros, at most `max`. */
function indexOf(token: string, max: number, path: string): number {
    if (!/^(0|[1-9][0-9]*)$/.test(token) || Number(token) > max) {
        throw new Error(`"${path}" has no element "${token}".`);
    }
    return Number(token);
}

/** The value at `tokens`, reading only own keys; throws when it isn't there. */
function get(doc: Json, tokens: readonly string[], path: string): Json {
    let at: Json = doc;
    for (const token of tokens) {
        if (Array.isArray(at)) {
            at = at[indexOf(token, at.length - 1, path)]!;
        } else if (isContainer(at) && Object.hasOwn(at, token)) {
            at = at[token]!;
        } else {
            throw new Error(`"${path}" isn't in the document.`);
        }
    }
    return at;
}

/** The container the last token is in, and that token; the root has none. */
function parentOf(doc: Json, tokens: readonly string[], path: string): { parent: Container; key: string } {
    const parent = get(doc, tokens.slice(0, -1), path);
    if (!isContainer(parent)) {
        throw new Error(`"${path}" is inside a value that isn't an object or an array.`);
    }
    return { parent, key: tokens[tokens.length - 1]! };
}

/** Deep equality as JSON: objects by their keys regardless of order. */
function sameJson(a: unknown, b: unknown): boolean {
    if (a === b) {
        return true;
    }
    if (Array.isArray(a) || Array.isArray(b)) {
        return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
    }
    if (!isContainer(a) || !isContainer(b)) {
        return false;
    }
    const keys = Object.keys(a);
    return (
        keys.length === Object.keys(b).length &&
        keys.every((key) => Object.hasOwn(b, key) && sameJson((a as never)[key], (b as never)[key]))
    );
}

/** A value's JSON, in UTF-8 bytes. */
const bytesOf = (text: string) => Buffer.byteLength(text);

/**
 * A value as plain JSON: a copy, so the patch never shares it with the
 * document. Refused when the document with it would be over `room`
 * bytes, before it is copied, so no patch grows a document past its
 * budget, even one doubling itself with `copy`.
 */
function jsonOf(value: unknown, path: string, room = Number.POSITIVE_INFINITY): Json {
    if (value === undefined) {
        throw new Error(`The value for "${path}" is missing.`);
    }
    const text = JSON.stringify(value);
    if (bytesOf(text) > room) {
        throw new Error(`The document would be over its size limit with "${path}".`);
    }
    return JSON.parse(text) as Json;
}

function add(doc: Json, tokens: readonly string[], value: Json, path: string): Json {
    if (!tokens.length) {
        return value;
    }
    const { parent, key } = parentOf(doc, tokens, path);
    if (Array.isArray(parent)) {
        parent.splice(key === '-' ? parent.length : indexOf(key, parent.length, path), 0, value);
    } else {
        parent[key] = value;
    }
    return doc;
}

function remove(doc: Json, tokens: readonly string[], path: string): Json {
    if (!tokens.length) {
        throw new Error('A patch may not remove the whole document.');
    }
    const { parent, key } = parentOf(doc, tokens, path);
    if (Array.isArray(parent)) {
        parent.splice(indexOf(key, parent.length - 1, path), 1);
    } else if (Object.hasOwn(parent, key)) {
        delete parent[key];
    } else {
        throw new Error(`"${path}" isn't in the document.`);
    }
    return doc;
}

/**
 * The document after every operation, applied to a copy. Throws a
 * `JsonPatchError` naming the first operation that can't apply. No
 * operation may take the document over `maxBytes` of JSON: each value is
 * measured against the room left before it is copied in.
 */
export function applyJsonPatch(
    document: unknown,
    operations: readonly JsonPatchOperation[],
    { maxBytes = Number.POSITIVE_INFINITY }: { maxBytes?: number } = {},
): unknown {
    let doc = jsonOf(document, '');
    let bytes = bytesOf(JSON.stringify(doc));
    /**
     * The bytes a value written at `tokens` may take: the room left, plus
     * what it takes the place of (an object's existing member, or the
     * whole document at ""). `add` and `copy` insert into an array,
     * displacing no element; `replace` takes an element's place.
     */
    const room = (tokens: readonly string[], replacing = false) => {
        if (!tokens.length) {
            return maxBytes;
        }
        const parent = get(doc, tokens.slice(0, -1), '');
        const key = tokens[tokens.length - 1]!;
        const displaced = Array.isArray(parent)
            ? replacing
                ? bytesOf(JSON.stringify(get(parent, [key], '')))
                : 0
            : isContainer(parent) && Object.hasOwn(parent, key)
              ? bytesOf(JSON.stringify(parent[key]))
              : 0;
        return maxBytes - bytes + displaced;
    };
    /** `room` where the target may not exist yet: its parent's errors are the operation's own, later. */
    const roomAt = (tokens: readonly string[]) => {
        try {
            return room(tokens);
        } catch {
            return maxBytes - bytes;
        }
    };
    operations.forEach((operation, index) => {
        try {
            const tokens = tokensOf(operation.path);
            switch (operation.op) {
                case 'add':
                    doc = add(doc, tokens, jsonOf(operation.value, operation.path, roomAt(tokens)), operation.path);
                    break;
                case 'remove':
                    doc = remove(doc, tokens, operation.path);
                    break;
                case 'replace': {
                    get(doc, tokens, operation.path);
                    const value = jsonOf(operation.value, operation.path, room(tokens, true));
                    doc = tokens.length
                        ? add(remove(doc, tokens, operation.path), tokens, value, operation.path)
                        : value;
                    break;
                }
                case 'move': {
                    const from = tokensOf(operation.from);
                    if (operation.path !== operation.from && operation.path.startsWith(`${operation.from}/`)) {
                        throw new Error(`"${operation.from}" can't move into itself.`);
                    }
                    const value = get(doc, from, operation.from);
                    doc = add(remove(doc, from, operation.from), tokens, value, operation.path);
                    break;
                }
                case 'copy':
                    doc = add(
                        doc,
                        tokens,
                        jsonOf(get(doc, tokensOf(operation.from), operation.from), operation.from, roomAt(tokens)),
                        operation.path,
                    );
                    break;
                case 'test':
                    if (!sameJson(get(doc, tokens, operation.path), jsonOf(operation.value, operation.path))) {
                        throw new Error(`"${operation.path}" doesn't have the value the test expects.`);
                    }
                    break;
            }
            bytes = bytesOf(JSON.stringify(doc));
            if (bytes > maxBytes) {
                throw new Error('The document would be over its size limit.');
            }
        } catch (error) {
            throw new JsonPatchError(index, error instanceof Error ? error.message : String(error));
        }
    });
    return doc;
}
