/**
 * Dataset views (CB-451): every refusal code a view route answers is a
 * constant of the contract (`VIEW_READ_CODES`, `VIEW_WRITE_CODES`), and
 * each one a server sends is in its source as that literal, so a client
 * that compares the constant compares what comes. An analytical table's
 * rows, index and lookup answer `dataspace.view_analytical`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import {
    VIEW_READ_CODES,
    VIEW_REFUSAL_CODES,
    VIEW_WRITE_CODES,
    type ViewReadCode,
    type ViewRefusalCode,
} from '@socio/shared/dataset-views/contract';

import { specFixture } from './helpers/spec-fixture.js';

const cleanup: Array<() => void> = [];
afterEach(() => {
    for (const fn of cleanup.splice(0)) {
        fn();
    }
});

const root = join(import.meta.dirname, '..');
const sourceOf = (dir: string): string[] =>
    readdirSync(join(root, dir)).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(join(root, path)).isDirectory()) {
            return sourceOf(path);
        }
        return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [readFileSync(join(root, path), 'utf8')] : [];
    });

it('names every view refusal code once, as the server sends it', () => {
    const codes: ViewRefusalCode[] = Object.values(VIEW_REFUSAL_CODES);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes).toEqual([...Object.values(VIEW_READ_CODES), ...Object.values(VIEW_WRITE_CODES)]);
    // Both clients compare these: their values never change.
    expect(VIEW_READ_CODES.cursorStale).toBe('cursor_stale');
    expect(VIEW_WRITE_CODES.viewConflict).toBe('view_conflict');
    const read: ViewReadCode[] = [
        'flags.unavailable',
        'dataspace.view_not_found',
        'dataspace.view_analytical',
        'dataspace.view_layout_unsupported',
        'dataspace.view_no_stamps',
        'dataspace.view_index_incomplete',
        'dataspace.view_row_too_large',
        'dataspace.view_key_too_long',
        'dataspace.cursor_invalid',
        'cursor_stale',
    ];
    expect(Object.values(VIEW_READ_CODES)).toEqual(expect.arrayContaining(read));
    // Each is a literal in what answers it: the view routes, the data space, the flag guard.
    const server = [
        ...sourceOf('src/server/dataspace'),
        ...sourceOf('packages/foundation/src/dataspace'),
        ...sourceOf('packages/foundation/src/flags'),
    ].join('\n');
    expect(Object.values(VIEW_READ_CODES).filter((code) => !server.includes(`'${code}'`))).toEqual([]);
});

it('answers an analytical table’s rows, index and lookup with its own code', async () => {
    const f = await specFixture(
        [
            {
                name: 'events',
                columns: [
                    { name: 'day', type: 'TEXT', analyticalType: 'DATE' },
                    { name: 'n', type: 'INTEGER' },
                ],
                rows: [{ day: '2026-01-02', n: 1 }],
            },
        ],
        {},
        {},
        { engine: 'duckdb' },
    );
    cleanup.push(f.close);
    const views = f.space.tableViews;
    expect(views.list('u_ana', f.dataset.id, 'events', '1').table).toMatchObject({ analytical: true });
    const refusal = { status: 400, code: VIEW_READ_CODES.viewAnalytical };
    await expect(views.rows('u_ana', f.dataset.id, 'events', 'default', { schema: 1 }, 'UTC')).rejects.toMatchObject(
        refusal,
    );
    await expect(views.index('u_ana', f.dataset.id, 'events', 'default', { schema: 1 }, 'UTC')).rejects.toMatchObject(
        refusal,
    );
    await expect(views.lookup('u_ana', f.dataset.id, 'events', { schema: 1, keys: ['"a"'] })).rejects.toMatchObject(
        refusal,
    );
});
