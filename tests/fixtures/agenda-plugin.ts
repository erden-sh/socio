import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import type { SchemaSet } from '@socio/data/migrate';
import type { PluginManifest } from '@socio/shared/plugins/plugins';
import type { User } from '@socio/shared/types';

import { pluginTool } from '../../src/server/plugins/bundle-types.js';
import type { BundledPlugin, PluginContext, PluginToolDefinition } from '../../src/server/plugins/bundled.js';
import { bundledPlugins } from '../../src/server/plugins/bundled.js';
import { PluginToolError } from '../../src/server/plugins/errors.js';
import { bundledPluginSchemas } from '../../src/server/plugins/plugin-schemas.js';

/**
 * A bundled plugin for tests only: a small shared agenda with tools, its own
 * table and per-plugin scopes. It stands in for the calendar the tests used
 * before that plugin was removed, so the bundled-plugin paths (conditional
 * schemas, tools for socios and connected agents, audiences) stay covered.
 * Importing this module registers it in this test file's module graph.
 */
export const AGENDA_ID = 'agenda';

export const agendaSchema: SchemaSet = {
    id: AGENDA_ID,
    migrations: [
        {
            version: 1,
            name: 'agenda events',
            phase: 'expand',
            compatible: 'A new table, so no row an older build wrote can break it.',
            up: `CREATE TABLE agenda_events(id TEXT PRIMARY KEY, title TEXT NOT NULL, startAt INTEGER NOT NULL, source TEXT NOT NULL DEFAULT '', sourceId TEXT NOT NULL DEFAULT '', createdBy TEXT NOT NULL, createdVia TEXT NOT NULL DEFAULT '', createdAt INTEGER NOT NULL);
CREATE UNIQUE INDEX agenda_events_source ON agenda_events(source, sourceId) WHERE sourceId <> '';`,
        },
    ],
};

interface Row {
    id: string;
    title: string;
    startAt: number;
    source: string;
    sourceId: string;
    createdBy: string;
    createdVia: string;
}

const ref = {
    id: z.string().max(100).optional(),
    source: z.string().max(40).optional(),
    sourceId: z.string().max(200).optional(),
};

function view(ctx: PluginContext, row: Row) {
    const name = ctx.users().find((user) => user.id === row.createdBy)?.name ?? 'Someone no longer here';
    return {
        id: row.id,
        title: row.title,
        start: new Date(row.startAt).toISOString(),
        source: row.source,
        sourceId: row.sourceId,
        createdBy: { id: row.createdBy, name },
        createdVia: row.createdVia,
    };
}

function startOf(value: string) {
    const at = Date.parse(value);
    if (Number.isNaN(at)) {
        throw new PluginToolError('start must be an ISO time.', 400);
    }
    return at;
}

function mustUse(ctx: PluginContext, person: User) {
    if (!ctx.mayUse(person)) {
        throw new PluginToolError('You can’t use this agenda.', 403);
    }
}

function find(ctx: PluginContext, args: Record<string, unknown>) {
    const { id, source, sourceId } = args as { id?: string; source?: string; sourceId?: string };
    const row = id
        ? ctx.db.prepare('SELECT * FROM agenda_events WHERE id=?').get(id)
        : source && sourceId
          ? ctx.db.prepare('SELECT * FROM agenda_events WHERE source=? AND sourceId=?').get(source, sourceId)
          : undefined;
    if (!row) {
        throw new PluginToolError('No such event.', 404);
    }
    return row as unknown as Row;
}

export const agendaTools: PluginToolDefinition[] = [
    pluginTool({
        name: 'list_events',
        description: 'List the agenda’s events.',
        permission: 'agenda:read',
        input: {},
        annotations: { readOnlyHint: true, destructiveHint: false },
        run: async (_args, call, ctx) => {
            mustUse(ctx, call.person);
            const rows = ctx.db.prepare('SELECT * FROM agenda_events ORDER BY startAt').all() as unknown as Row[];
            return { events: rows.map((row) => view(ctx, row)) };
        },
    }),
    pluginTool({
        name: 'create_event',
        description: 'Add an event; the same source and sourceId updates it instead.',
        permission: 'agenda:write',
        input: {
            title: z.string().min(1).max(200),
            start: z.string().max(40),
            source: z.string().max(40).optional(),
            sourceId: z.string().max(200).optional(),
        },
        annotations: { readOnlyHint: false, destructiveHint: false },
        run: async (args, call, ctx) => {
            mustUse(ctx, call.person);
            const {
                title,
                start,
                source = '',
                sourceId = '',
            } = args as {
                title: string;
                start: string;
                source?: string;
                sourceId?: string;
            };
            const startAt = startOf(start);
            if (sourceId) {
                const found = ctx.db
                    .prepare('SELECT * FROM agenda_events WHERE source=? AND sourceId=?')
                    .get(source, sourceId) as unknown as Row | undefined;
                if (found) {
                    if (found.title === title && found.startAt === startAt) {
                        return { outcome: 'unchanged', event: view(ctx, found) };
                    }
                    ctx.db
                        .prepare('UPDATE agenda_events SET title=?, startAt=? WHERE id=?')
                        .run(title, startAt, found.id);
                    return { outcome: 'updated', event: view(ctx, { ...found, title, startAt }) };
                }
            }
            const row: Row = {
                id: randomUUID(),
                title,
                startAt,
                source,
                sourceId,
                createdBy: call.person.id,
                createdVia: call.via.slice(0, 200),
            };
            ctx.db
                .prepare(
                    'INSERT INTO agenda_events(id, title, startAt, source, sourceId, createdBy, createdVia, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                )
                .run(
                    row.id,
                    row.title,
                    row.startAt,
                    row.source,
                    row.sourceId,
                    row.createdBy,
                    row.createdVia,
                    Date.now(),
                );
            return { outcome: 'created', event: view(ctx, row) };
        },
    }),
    pluginTool({
        name: 'update_event',
        description: 'Change an event’s title, by id or by source and sourceId.',
        permission: 'agenda:write',
        input: { ...ref, title: z.string().min(1).max(200).optional() },
        annotations: { readOnlyHint: false, destructiveHint: false },
        run: async (args, call, ctx) => {
            mustUse(ctx, call.person);
            const row = find(ctx, args);
            const title = (args.title as string | undefined) ?? row.title;
            ctx.db.prepare('UPDATE agenda_events SET title=? WHERE id=?').run(title, row.id);
            return { outcome: 'updated', event: view(ctx, { ...row, title }) };
        },
    }),
    pluginTool({
        name: 'delete_event',
        description: 'Delete an event, by id or by source and sourceId.',
        permission: 'agenda:write',
        input: ref,
        annotations: { readOnlyHint: false, destructiveHint: true },
        run: async (args, call, ctx) => {
            mustUse(ctx, call.person);
            const row = find(ctx, args);
            ctx.db.prepare('DELETE FROM agenda_events WHERE id=?').run(row.id);
            return { deleted: row.id };
        },
    }),
];

export const agendaManifest: PluginManifest = {
    id: AGENDA_ID,
    name: 'Agenda',
    version: '1.0.0',
    author: 'Socio tests',
    description: 'A shared agenda of events, for tests of bundled plugins.',
    entry: { path: '/' },
    display: 'embed',
    permissions: ['agenda:read', 'agenda:write'],
    audience: 'members',
    mcp: {
        tools: agendaTools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            scope: tool.permission,
        })),
    },
};

export const agendaBundle: BundledPlugin = {
    manifest: agendaManifest,
    tools: agendaTools,
};

bundledPlugins[AGENDA_ID] = agendaBundle;
bundledPluginSchemas[AGENDA_ID] = agendaSchema;
