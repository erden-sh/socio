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

it('stops a patch that grows the document past its budget, before copying it', () => {
    const big = { text: 'x'.repeat(1_000) };
    // Each copy of the root doubles the document: refused once it would pass 10 kB.
    const doubling = Array.from({ length: 30 }, (_, i) => ({ op: 'copy' as const, from: '', path: `/copy${i}` }));
    let failure: unknown;
    try {
        applyJsonPatch(big, doubling, { maxBytes: 10_000 });
    } catch (error) {
        failure = error;
    }
    expect(failure).toBeInstanceOf(JsonPatchError);
    expect(failure).toMatchObject({ index: 3, message: expect.stringMatching(/size limit/) });
    // An added or a replacing value over the room left is refused too; within it, it applies.
    expect(() =>
        applyJsonPatch(big, [{ op: 'add', path: '/more', value: 'y'.repeat(9_500) }], { maxBytes: 10_000 }),
    ).toThrow(/size limit/);
    expect(() =>
        applyJsonPatch(big, [{ op: 'replace', path: '/text', value: 'y'.repeat(10_000) }], { maxBytes: 10_000 }),
    ).toThrow(/size limit/);
    expect(
        applyJsonPatch(big, [{ op: 'replace', path: '/text', value: 'y'.repeat(8_000) }], { maxBytes: 10_000 }),
    ).toEqual({ text: 'y'.repeat(8_000) });
});

it('counts what a value takes the place of: adding over a member or copying onto one may shrink the document', () => {
    const full = { a: 'x'.repeat(4_000), b: 'y'.repeat(4_000), list: ['z'.repeat(1_000)] };
    const limit = { maxBytes: 10_000 };
    // Over an existing member, the old value's bytes are room again, as for replace.
    expect(applyJsonPatch(full, [{ op: 'add', path: '/a', value: 'w'.repeat(4_500) }], limit)).toMatchObject({
        a: 'w'.repeat(4_500),
    });
    expect(applyJsonPatch(full, [{ op: 'copy', from: '/b', path: '/a' }], limit)).toMatchObject({
        a: 'y'.repeat(4_000),
    });
    expect(applyJsonPatch(full, [{ op: 'add', path: '', value: { small: true } }], limit)).toEqual({ small: true });
    // An array element is inserted: it displaces none.
    expect(() => applyJsonPatch(full, [{ op: 'add', path: '/list/0', value: 'v'.repeat(2_000) }], limit)).toThrow(
        /size limit/,
    );
    expect(() => applyJsonPatch(full, [{ op: 'copy', from: '/a', path: '/c' }], limit)).toThrow(/size limit/);
});

it('lets a replace inside an array take its element’s place, even at the size limit', () => {
    const doc = { widths: [6, 6], text: 'x' };
    const exact = { maxBytes: Buffer.byteLength(JSON.stringify(doc)) };
    expect(applyJsonPatch(doc, [{ op: 'replace', path: '/widths/0', value: 7 }], exact)).toEqual({
        widths: [7, 6],
        text: 'x',
    });
    // An insertion at the same place has no room.
    expect(() => applyJsonPatch(doc, [{ op: 'add', path: '/widths/0', value: 7 }], exact)).toThrow(/size limit/);
    // Nor does a replacement that is larger than what it replaces.
    expect(() => applyJsonPatch(doc, [{ op: 'replace', path: '/widths/0', value: 70 }], exact)).toThrow(/size limit/);
});
