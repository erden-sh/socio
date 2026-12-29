import { expect, it } from 'vitest';

import type { DotTurn } from '@socio/foundation/turns/turn';
import { defaultHomeLayout, type StoredHomeLayout } from '@socio/shared/home/layout';

import { dotTurnHooks } from '../src/server/composition/dots.js';

// `arrange_home` (socio-196): offered only where its proposal can reach the
// one person it is for, and never a save.

const turn = (extra: Partial<DotTurn> = {}) =>
    ({ userId: 'alice', threadId: 't', channel: false, said: 'tidy my Home', check: () => {}, ...extra }) as DotTurn;

function hooks({ on = true, room = false, stored }: { on?: boolean; room?: boolean; stored?: StoredHomeLayout } = {}) {
    return dotTurnHooks({
        modules: [],
        context: {} as never,
        run: (async () => {}) as never,
        capabilities: {} as never,
        approvals: {} as never,
        home: { read: () => stored, room: () => room },
        flags: () => ({ enabled: () => on, toolsOff: () => new Set<string>() }) as never,
    });
}
const names = (options: Parameters<typeof hooks>[0], extra?: Partial<DotTurn>) =>
    hooks(options)
        .tools(turn(extra))
        .map((tool) => tool.name);

it('is offered in a person’s own chat turn with the flag on, and nowhere else', () => {
    expect(names({})).toContain('arrange_home');
    expect(names({ on: false })).not.toContain('arrange_home');
    expect(names({ room: true })).not.toContain('arrange_home');
    expect(names({}, { channel: true })).not.toContain('arrange_home');
    // A scheduled, job or voice turn, or one that carries on after an approval.
    expect(names({}, { said: undefined })).not.toContain('arrange_home');
});

it('proposes operations on the saved Home, says which did nothing, and saves nothing', async () => {
    const stored = { revision: 4, layout: defaultHomeLayout() };
    const before = JSON.stringify(stored);
    const tool = hooks({ stored })
        .tools(turn())
        .find((one) => one.name === 'arrange_home')!;
    const result = await (tool.execute as (args: unknown) => Promise<unknown>)({
        operations: [
            { op: 'move', place: 'upcoming', to: 'top' },
            { op: 'remove', place: 'issue-chart' },
        ],
    });
    expect(result).toMatchObject({
        operations: [{ op: 'move', place: 'upcoming', to: 'top' }],
        refused: [{ why: 'not-on-home' }],
        mode: 'boxed',
        saved: false,
    });
    expect(JSON.stringify(stored)).toBe(before);
});

it('builds a later call in the same turn on what an earlier one proposed', async () => {
    const tool = hooks({})
        .tools(turn())
        .find((one) => one.name === 'arrange_home')!;
    const call = tool.execute as (args: unknown) => Promise<{ operations: unknown[]; refused: unknown[] }>;
    await call({ operations: [{ op: 'add', place: 'issue-chart' }] });
    const wider = await call({ operations: [{ op: 'width', place: 'issue-chart', columns: 12 }] });
    expect(wider.refused).toEqual([]);
    // The whole proposal, so a chat's latest card stands on its own.
    expect(wider.operations).toMatchObject([{ op: 'add' }, { op: 'width' }]);
});
