import { expect, it, vi } from 'vitest';

import { proposedOps } from '../src/shell/home-now/proposal';
import { readRun } from '../src/shell/home-now/surface/Say';

// What a run's events say a socio proposed for Home (socio-196).
vi.mock('@copilotkit/react-core/v2', () => ({}));

const events = (...list: unknown[]) => list.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
const operations = [{ op: 'move', place: 'waiting', to: 'top' }];

it('reads the answer and the operations, and nothing from other tools', () => {
    const run = events(
        { type: 'TOOL_CALL_RESULT', content: JSON.stringify({ results: [] }) },
        { type: 'TOOL_CALL_RESULT', content: JSON.stringify({ operations, saved: false }) },
        { type: 'TOOL_CALL_RESULT', content: 'not JSON' },
        { type: 'TEXT_MESSAGE_CONTENT', delta: 'Waiting is ' },
        { type: 'TEXT_MESSAGE_CONTENT', delta: 'first now.' },
    );
    expect(readRun(run)).toEqual({ answer: 'Waiting is first now.', operations });
});

it('takes a failed run as a failure', () => {
    expect(() => readRun(events({ type: 'RUN_ERROR', message: 'x' }))).toThrow();
});

it('refuses operations it does not know', () => {
    expect(proposedOps({ operations: [{ op: 'delete_everything' }] })).toBeUndefined();
});
