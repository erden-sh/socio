/**
 * Socio's `defineTool`: a tool answers only with outcomes the chat's list of
 * steps can read. The unknown words below are checked by the compiler.
 */
import '@socio/foundation/no-vendor-telemetry';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { defineTool as runtimeTool } from '@copilotkit/runtime/v2';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { defineTool, type OutsideAnswer } from '@socio/foundation/turns/define-tool';

const tool = { name: 'file_it', description: 'Files it.', parameters: z.object({ title: z.string() }) };

it('takes the outcomes on the list, free text, and answers without one', async () => {
    const filed = defineTool({
        ...tool,
        execute: async ({ title }) =>
            title ? { outcome: 'filed', title } : { outcome: 'forbidden', message: 'It needs a title.' },
    });
    expect(await filed.execute!({ title: '' })).toEqual({ outcome: 'forbidden', message: 'It needs a title.' });
    const approved: { status: 'approved'; outcome: string } = { status: 'approved', outcome: 'Shared the page.' };
    expect(defineTool({ ...tool, execute: async () => approved }).name).toBe('file_it');
    expect(defineTool({ ...tool, execute: async () => ({ rows: [] }) }).name).toBe('file_it');
    expect(defineTool({ ...tool, execute: async () => 'Filed.' }).name).toBe('file_it');
});

it('refuses, when compiled, a word the list lacks', () => {
    // @ts-expect-error -- `nope` is on no side of TOOL_OUTCOMES
    defineTool({ ...tool, execute: async () => ({ outcome: 'nope', message: 'Not filed.' }) });
    // @ts-expect-error -- one of its answers is
    defineTool({ ...tool, execute: async ({ title }) => (title ? { outcome: 'filed' } : { outcome: 'nope' }) });
});

it('refuses, when compiled, an answer whose words the type lost on the way', async () => {
    const helper = async () => ({ outcome: 'nope', message: 'Not filed.' });
    // @ts-expect-error -- a helper's word is any text
    defineTool({ ...tool, execute: helper });
    const erased = async (work: () => unknown) => work();
    // @ts-expect-error -- around `execute`, a helper that answers `unknown`
    defineTool({ ...tool, execute: () => erased(() => ({ outcome: 'nope' })) });
    const record: Record<string, unknown> = { outcome: 'nope' };
    // @ts-expect-error -- fields of any name and type
    defineTool({ ...tool, execute: async () => record });
    const denied: { status: 'approved' | 'denied'; outcome: string } = { status: 'denied', outcome: 'Denied.' };
    // @ts-expect-error -- only an approved action's outcome is free text
    defineTool({ ...tool, execute: async () => denied });

    // One that keeps the type is read as the answer itself.
    const kept = async <Answer>(work: () => Answer | Promise<Answer>) => work();
    const word = async (): Promise<{ outcome: 'filed' | 'forbidden' }> => ({ outcome: 'filed' });
    expect(await defineTool({ ...tool, execute: () => kept(word) }).execute!({ title: 'A' })).toEqual({
        outcome: 'filed',
    });
    // @ts-expect-error -- so its unknown word is found
    defineTool({ ...tool, execute: () => kept(async () => ({ outcome: 'nope' as const })) });
    // What comes from outside Socio is said to.
    const page: unknown = { title: 'Acme' };
    expect(defineTool({ ...tool, execute: async () => page as OutsideAnswer }).name).toBe('file_it');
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
