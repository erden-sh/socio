/**
 * Socio's `defineTool`: a tool answers only with outcomes the chat's list of
 * steps can read. The unknown words below are checked by the compiler.
 */
import '@socio/foundation/no-vendor-telemetry';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { defineTool as runtimeTool, type ToolDefinition } from '@copilotkit/runtime/v2';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { defineTool, type OutsideAnswer } from '@socio/foundation/turns/define-tool';

import { guarded } from '../src/server/dashboards/agent-read.js';
import { answered } from '../src/server/metrics/agent-read.js';
import { pluginTool, type PluginToolDefinition } from '../src/server/plugins/bundle-types.js';

const tool = { name: 'file_it', description: 'Files it.', parameters: z.object({ title: z.string() }) };

/** Where tools are used: only here does an answer the list lacks fail to compile. */
const uses = (...tools: ToolDefinition[]) => tools.map((one) => one.name);
const act = (one: ToolDefinition, title: string) => one.execute!({ title });

/** A tool's usual helper: the work's answer, or the error the agent can act on. */
const attempt = async <const Answer>(work: () => Answer | Promise<Answer>) => {
    try {
        return await work();
    } catch {
        return { error: 'Not filed.', code: 'http_403' };
    }
};
const row: { rows: number[]; note?: string } = { rows: [1] };
const word = async (): Promise<{ outcome: 'filed' | 'forbidden' }> => ({ outcome: 'filed' });

it('takes the outcomes on the list, an approval’s text, and answers without one', async () => {
    const filed = defineTool({
        ...tool,
        execute: async ({ title }) =>
            title ? { outcome: 'filed', title } : { outcome: 'forbidden', message: 'It needs a title.' },
    });
    expect(await act(filed, '')).toEqual({ outcome: 'forbidden', message: 'It needs a title.' });
    const approval = { status: 'denied', outcome: 'Too wide.' } as
        | { status: 'approved'; outcome: string }
        | { status: 'denied'; outcome: string };
    const page: unknown = { title: 'Acme' };
    expect(
        uses(
            defineTool({ ...tool, execute: async () => approval }),
            defineTool({ ...tool, execute: async () => ({ rows: [] }) }),
            defineTool({ ...tool, execute: async () => row }),
            defineTool({ ...tool, execute: async () => 'Filed.' }),
            // What comes from outside Socio is said to.
            defineTool({ ...tool, execute: async () => page as OutsideAnswer }),
        ),
    ).toHaveLength(5);
});

it('reads an answer through the helper that catches its errors', async () => {
    const kept = defineTool({
        ...tool,
        execute: ({ title }) => attempt(async () => ({ outcome: 'filed', title })),
    });
    expect(await act(kept, 'A')).toEqual({ outcome: 'filed', title: 'A' });
    const plain = defineTool({ ...tool, execute: () => attempt(() => row) });
    expect(uses(plain, defineTool({ ...tool, execute: () => attempt(word) }))).toHaveLength(2);
});

it('refuses, when compiled, a word the list lacks', () => {
    // @ts-expect-error -- `nope` is on no side of TOOL_OUTCOMES
    uses(defineTool({ ...tool, execute: async () => ({ outcome: 'nope', message: 'Not filed.' }) }));
    // @ts-expect-error -- one of its answers is
    uses(defineTool({ ...tool, execute: async ({ title }) => ({ outcome: title ? 'filed' : 'nope' }) }));
    // @ts-expect-error -- in a helper with an answer of its own for errors
    uses(defineTool({ ...tool, execute: () => attempt(async () => ({ outcome: 'nope' })) }));
    // @ts-expect-error -- the same, its type kept by hand
    uses(defineTool({ ...tool, execute: () => attempt(async () => ({ outcome: 'nope' as const })) }));
});

it('refuses, when compiled, an answer whose words the type lost on the way', () => {
    const helper = async () => ({ outcome: 'nope', message: 'Not filed.' });
    // @ts-expect-error -- a helper's word is any text
    uses(defineTool({ ...tool, execute: helper }));
    // @ts-expect-error -- in the helper that catches too
    uses(defineTool({ ...tool, execute: () => attempt(helper) }));
    const erased = async (work: () => unknown) => work();
    // @ts-expect-error -- around `execute`, a helper that answers `unknown`
    uses(defineTool({ ...tool, execute: () => erased(() => ({ outcome: 'nope' })) }));
    const some = async (): Promise<object> => ({ outcome: 'nope' });
    // @ts-expect-error -- an object that doesn't say its fields
    uses(defineTool({ ...tool, execute: some }));
    // @ts-expect-error -- in the helper that catches too
    uses(defineTool({ ...tool, execute: () => attempt(some) }));
    const record: Record<string, unknown> = { outcome: 'nope' };
    // @ts-expect-error -- fields of any name and type
    uses(defineTool({ ...tool, execute: async () => record }));
    const pending: { status: 'approved' | 'pending'; outcome: string } = { status: 'pending', outcome: 'Waits.' };
    // @ts-expect-error -- a status that says neither done nor refused leaves its text unread
    uses(defineTool({ ...tool, execute: async () => pending }));
});

it('refuses, when compiled, a lost answer that a helper adds fields to', async () => {
    const some = async (): Promise<object> => ({ outcome: 'nope' });
    const record = async (): Promise<Record<string, unknown>> => ({ outcome: 'nope' });
    const unlisted = async () => ({ outcome: 'nope' as const });
    // The metrics tools' helper, then the dashboard tools'.
    uses(defineTool({ ...tool, execute: () => answered(async () => row) }));
    uses(defineTool({ ...tool, execute: () => answered(word) }));
    // @ts-expect-error -- an object that doesn't say its fields
    uses(defineTool({ ...tool, execute: () => answered(some) }));
    // @ts-expect-error -- fields of any name and type
    uses(defineTool({ ...tool, execute: () => answered(record) }));
    // @ts-expect-error -- a word the list lacks
    uses(defineTool({ ...tool, execute: () => answered(unlisted) }));
    uses(defineTool({ ...tool, execute: () => guarded(async () => row) }));
    uses(defineTool({ ...tool, execute: () => guarded(word) }));
    // @ts-expect-error -- an object that doesn't say its fields
    uses(defineTool({ ...tool, execute: () => guarded(some) }));
    // @ts-expect-error -- fields of any name and type
    uses(defineTool({ ...tool, execute: () => guarded(record) }));
    // @ts-expect-error -- a word the list lacks
    uses(defineTool({ ...tool, execute: () => guarded(unlisted) }));
    expect(await answered(word)).toMatchObject({ outcome: 'filed' });
});

it('checks a plugin’s tools the same way', () => {
    const plugin = {
        name: 'file_event',
        description: 'Files it.',
        permission: 'agenda:write',
        input: {},
        annotations: { readOnlyHint: false, destructiveHint: false },
    };
    const some = async (): Promise<object> => ({ outcome: 'nope' });
    const record = async (): Promise<Record<string, unknown>> => ({ outcome: 'nope' });
    const gives = (...tools: PluginToolDefinition[]) => tools.map((one) => one.name);
    expect(gives(pluginTool({ ...plugin, run: word }), pluginTool({ ...plugin, run: async () => row }))).toHaveLength(
        2,
    );
    // @ts-expect-error -- a word the list lacks
    gives(pluginTool({ ...plugin, run: async () => ({ outcome: 'nope' }) }));
    // @ts-expect-error -- an object that doesn't say its fields
    gives(pluginTool({ ...plugin, run: some }));
    // @ts-expect-error -- fields of any name and type
    gives(pluginTool({ ...plugin, run: record }));
    // @ts-expect-error -- not made by `pluginTool`, so not checked
    gives({ ...plugin, run: record });
});

it('never casts the result, which would skip the check', () => {
    const files = readdirSync('src/server', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    const casts = files.filter((file) =>
        /\bas ToolDefinition\b(?!\[)/.test(readFileSync(join('src/server', file), 'utf8')),
    );
    expect(casts).toEqual([]);
});

it('is what every socio tool on the server is defined with', () => {
    const files = readdirSync('src/server', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    const around = files.filter((file) =>
        /import \{[^}]*\bdefineTool\b[^}]*\} from '@copilotkit/.test(readFileSync(join('src/server', file), 'utf8')),
    );
    expect(around).toEqual([]);
});

it('makes what the runtime’s own makes', () => {
    const config = { ...tool, execute: async () => ({ outcome: 'filed' as const }) };
    expect(defineTool(config)).toEqual(runtimeTool(config));
});
