import { createElement as h } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

// A tab stays mounted while another tab shows, so Capacity passes its focus to the machines it watches:
// Live's snapshot, the broker's largest answer, is read only while the tab shows, and the last answer
// stays on screen meanwhile.

const watching = { count: 0, subscribed: 0 };
const ANSWER = { kind: 'ready', list: { shown: false } } as const;
const machines = {
    get: () => ANSWER,
    subscribe: () => {
        watching.count += 1;
        watching.subscribed += 1;
        return () => {
            watching.count -= 1;
        };
    },
    refresh: () => Promise.resolve(),
};
vi.mock('../../src/net/factory/factory-data', () => ({ factoryDataFor: () => ({ machines }) }));

const { useMachines } = await import('../../src/factory/use-machines');

const seen: unknown[] = [];
function Probe({ active }: { readonly active: boolean }) {
    seen.push(useMachines({ origin: 'https://factory.example', fetch: vi.fn(), headers: () => ({}) }, active).state);
    return null;
}

describe('the machines a tab watches', () => {
    it('are read only while the tab shows, and keep their last answer meanwhile', () => {
        let tree!: ReactTestRenderer;
        act(() => {
            tree = create(h(Probe, { active: true }));
        });
        expect(watching.count).toBe(1);
        act(() => tree.update(h(Probe, { active: false })));
        expect(watching.count).toBe(0);
        expect(seen.at(-1)).toBe(ANSWER);
        act(() => tree.update(h(Probe, { active: true })));
        expect(watching.count).toBe(1);
        expect(watching.subscribed).toBe(2);
        act(() => tree.unmount());
        expect(watching.count).toBe(0);
    });
});
