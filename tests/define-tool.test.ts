/**
 * Socio's `defineTool`: a tool answers only with outcomes the chat's list of
 * steps can read. The unknown words below are checked by the compiler.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';
import { z } from 'zod';

import { defineTool } from '@socio/foundation/turns/define-tool';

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

it('is what every socio tool on the server is defined with', () => {
    const files = readdirSync('src/server', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    const around = files.filter((file) =>
        /import \{[^}]*\bdefineTool\b[^}]*\} from '@copilotkit/.test(readFileSync(join('src/server', file), 'utf8')),
    );
    expect(around).toEqual([]);
});

it('opts out of the runtime’s telemetry before it loads the runtime', () => {
    const imports = readFileSync('packages/foundation/src/turns/define-tool.ts', 'utf8').match(/^import .*$/gm);
    expect(imports?.[0]).toContain('no-vendor-telemetry');
    expect(process.env.COPILOTKIT_TELEMETRY_DISABLED).toBe('true');
});
