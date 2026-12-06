/**
 * JSON Patch (RFC 6902) for an agent's `update_dashboard` (CB-452, step
 * 14b): the six operations, the end-of-array `-`, escaped `~0`/`~1`
 * tokens, a failing `test` that leaves the document as it was, and
 * prototype keys that a patch never reaches.
 */
import { expect, it } from 'vitest';

import { applyJsonPatch, jsonPatch, JsonPatchError } from '../src/server/dashboards/json-patch.js';

const doc = () => ({ title: 'Sales', rows: [{ blocks: ['a', 'b'] }], blocks: { a: { n: 1 }, b: { n: 2 } } });

it('adds, removes, replaces, moves, copies and tests, in order', () => {
    const out = applyJsonPatch(doc(), [
        { op: 'test', path: '/title', value: 'Sales' },
        { op: 'replace', path: '/title', value: 'Revenue' },
        { op: 'add', path: '/blocks/c', value: { n: 3 } },
        { op: 'add', path: '/rows/0/blocks/1', value: 'c' },
        { op: 'remove', path: '/blocks/b' },
        { op: 'move', from: '/rows/0/blocks/2', path: '/rows/0/blocks/0' },
        { op: 'copy', from: '/blocks/a', path: '/blocks/d' },
    ]);
    expect(out).toEqual({
        title: 'Revenue',
        rows: [{ blocks: ['b', 'a', 'c'] }],
        blocks: { a: { n: 1 }, c: { n: 3 }, d: { n: 1 } },
    });
});

it('appends with "-", and refuses an index past the end or with leading zeros', () => {
    expect(applyJsonPatch(doc(), [{ op: 'add', path: '/rows/0/blocks/-', value: 'z' }])).toMatchObject({
        rows: [{ blocks: ['a', 'b', 'z'] }],
    });
    expect(applyJsonPatch(doc(), [{ op: 'add', path: '/rows/0/blocks/2', value: 'z' }])).toMatchObject({
        rows: [{ blocks: ['a', 'b', 'z'] }],
    });
    for (const path of ['/rows/0/blocks/3', '/rows/0/blocks/01', '/rows/-/blocks']) {
        expect(() => applyJsonPatch(doc(), [{ op: 'add', path, value: 'z' }])).toThrow(JsonPatchError);
    }
    // "-" names no element to remove or replace.
    expect(() => applyJsonPatch(doc(), [{ op: 'remove', path: '/rows/0/blocks/-' }])).toThrow(JsonPatchError);
});

it('reads "~1" as "/" and "~0" as "~", and refuses any other "~"', () => {
    const keys = { 'a/b': 1, 'm~n': 2, '~1': 3 };
    expect(applyJsonPatch(keys, [{ op: 'replace', path: '/a~1b', value: 10 }])).toMatchObject({ 'a/b': 10 });
    expect(applyJsonPatch(keys, [{ op: 'replace', path: '/m~0n', value: 20 }])).toMatchObject({ 'm~n': 20 });
    // "~01" is "~1", not "/".
    expect(applyJsonPatch(keys, [{ op: 'remove', path: '/~01' }])).toEqual({ 'a/b': 1, 'm~n': 2 });
    expect(() => applyJsonPatch(keys, [{ op: 'remove', path: '/m~2n' }])).toThrow(/isn't "~0" or "~1"/);
    expect(() => applyJsonPatch(keys, [{ op: 'remove', path: 'a' }])).toThrow(/JSON Pointer/);
});

it('applies all or nothing: a failed test names its operation and leaves the document', () => {
    const before = doc();
    let failure: unknown;
    try {
        applyJsonPatch(before, [
            { op: 'replace', path: '/title', value: 'Changed' },
            { op: 'test', path: '/blocks/a', value: { n: 2 } },
        ]);
    } catch (error) {
        failure = error;
    }
    expect(failure).toBeInstanceOf(JsonPatchError);
    expect(failure).toMatchObject({ index: 1 });
    expect(before).toEqual(doc());
    // Objects compare by keys, not their order.
    expect(() =>
        applyJsonPatch({ a: { x: 1, y: [1, { z: 2 }] } }, [
            { op: 'test', path: '/a', value: { y: [1, { z: 2 }], x: 1 } },
        ]),
    ).not.toThrow();
    expect(() => applyJsonPatch({ a: [1, 2] }, [{ op: 'test', path: '/a', value: [2, 1] }])).toThrow(JsonPatchError);
});

it('never reaches or sets a prototype', () => {
    expect(() => applyJsonPatch(doc(), [{ op: 'add', path: '/__proto__/polluted', value: true }])).toThrow(/__proto__/);
    expect(() => applyJsonPatch(doc(), [{ op: 'add', path: '/blocks/__proto__', value: { n: 9 } }])).toThrow(
        /__proto__/,
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    // Inherited keys aren't in the document: nothing to read, remove or test.
    expect(() => applyJsonPatch(doc(), [{ op: 'remove', path: '/constructor' }])).toThrow(/isn't in the document/);
    expect(() => applyJsonPatch(doc(), [{ op: 'copy', from: '/toString', path: '/x' }])).toThrow(
        /isn't in the document/,
    );
    // An own "constructor" key is plain data.
    const out = applyJsonPatch(doc(), [{ op: 'add', path: '/blocks/constructor', value: { n: 4 } }]) as {
        blocks: Record<string, unknown>;
    };
    expect(Object.hasOwn(out.blocks, 'constructor')).toBe(true);
    expect(Object.getPrototypeOf(out.blocks)).toBe(Object.prototype);
});

it('moves nothing into itself, and replaces or tests the whole document at ""', () => {
    expect(() => applyJsonPatch(doc(), [{ op: 'move', from: '/blocks', path: '/blocks/a/inner' }])).toThrow(
        /into itself/,
    );
    expect(applyJsonPatch(doc(), [{ op: 'move', from: '/blocks', path: '/blocks' }])).toEqual(doc());
    expect(applyJsonPatch(doc(), [{ op: 'replace', path: '', value: { title: 'New' } }])).toEqual({ title: 'New' });
    expect(() => applyJsonPatch(doc(), [{ op: 'remove', path: '' }])).toThrow(/whole document/);
});

it('takes only the six operations, each with its fields', () => {
    expect(jsonPatch.safeParse([{ op: 'add', path: '/a', value: 1 }]).success).toBe(true);
    expect(jsonPatch.safeParse([{ op: 'merge', path: '/a', value: 1 }]).success).toBe(false);
    expect(jsonPatch.safeParse([{ op: 'move', path: '/a' }]).success).toBe(false);
    expect(jsonPatch.safeParse([]).success).toBe(false);
    // A missing value is an error, not undefined written into the document.
    expect(() => applyJsonPatch(doc(), [{ op: 'add', path: '/x', value: undefined }])).toThrow(/missing/);
});
