/**
 * A socio's run as Home reads it: what it said, the changes it proposed, and
 * the steps it took, as the chat shows them.
 */
import type { HomeOp } from '@socio/shared/home/arrange';
import type { ReasoningStep, ToolStep, TraceStep } from '@socio/shared/runs/turn-steps';

import { proposedOps } from '../proposal';

interface RunEvent {
    type: string;
    messageId?: string;
    delta?: string;
    content?: string;
    toolCallId?: string;
    toolCallName?: string;
    timestamp?: number;
}

/** Takes a run's events as they arrive, in pieces of any size. */
export function runReader() {
    let rest = '';
    let answer = '';
    let operations: HomeOp[] = [];
    const steps: TraceStep[] = [];
    const calls = new Map<string, ToolStep>();
    let thought: (ReasoningStep & { part?: string }) | undefined;
    /** When the model began to think, ahead of its first words. */
    let began: number | undefined;
    /** Nothing more is coming, or it moved on: no step is left "thinking". */
    const settle = () => {
        if (thought) {
            thought.streaming = false;
        }
    };
    const take = (event: RunEvent) => {
        const at = event.timestamp ?? Date.now();
        if (event.type === 'RUN_ERROR') {
            throw new Error('run failed');
        }
        if (event.type === 'REASONING_MESSAGE_START') {
            // The next part of the same step: it is thinking again already.
            began = at;
            if (thought) {
                thought.streaming = true;
            }
            return;
        }
        if (event.type === 'REASONING_MESSAGE_END') {
            // Parts in a row stay one step: it is finished until the next one.
            settle();
            if (thought) {
                thought.span = { ...thought.span, end: at };
            }
            return;
        }
        if (event.type === 'REASONING_MESSAGE_CONTENT' || event.type === 'REASONING_MESSAGE_CHUNK') {
            if (!event.delta) {
                return;
            }
            if (!thought) {
                thought = {
                    kind: 'reasoning',
                    id: `r${steps.length}`,
                    text: '',
                    streaming: true,
                    span: { start: began ?? at },
                };
                steps.push(thought);
            } else if (thought.part !== event.messageId) {
                thought.text += '\n\n';
            }
            thought.part = event.messageId;
            thought.streaming = true;
            thought.text += event.delta;
            thought.span = { ...thought.span, end: at };
            return;
        }
        if (event.type === 'TEXT_MESSAGE_CONTENT' || event.type.startsWith('TOOL_CALL')) {
            // It moved on from thinking.
            settle();
            thought = undefined;
        }
        if (event.type === 'TEXT_MESSAGE_CONTENT') {
            answer += event.delta ?? '';
            return;
        }
        const id = event.toolCallId;
        if (!id) {
            return;
        }
        let step = calls.get(id);
        if (!step && event.toolCallName) {
            step = {
                kind: 'tool',
                id,
                call: { id, type: 'function', function: { name: event.toolCallName, arguments: '' } },
                span: { start: at },
            };
            calls.set(id, step);
            steps.push(step);
        }
        if (!step) {
            return;
        }
        if (event.type === 'TOOL_CALL_ARGS' || event.type === 'TOOL_CALL_CHUNK') {
            step.call.function.arguments += event.delta ?? '';
        }
        if (event.type === 'TOOL_CALL_RESULT') {
            step.result = event.content ?? '';
            step.span = { ...step.span, end: at };
            // Each result holds the whole proposal so far; another tool's is never one.
            if (step.call.function.name === 'arrange_home') {
                operations = proposedOps(event.content) ?? operations;
            }
        }
    };
    return {
        push(chunk: string) {
            const lines = (rest + chunk).split('\n');
            rest = lines.pop()!;
            for (const line of lines) {
                if (line.startsWith('data:')) {
                    take(JSON.parse(line.slice(5)) as RunEvent);
                }
            }
        },
        /** The run is over, however it ended. */
        finish: settle,
        /** The steps so far, as new objects: what draws them sees each change. */
        steps: (): TraceStep[] => steps.map((step) => ({ ...step })),
        result() {
            if (rest.startsWith('data:')) {
                take(JSON.parse(rest.slice(5)) as RunEvent);
                rest = '';
            }
            settle();
            return { answer: answer.trim(), operations };
        },
    };
}

/** A whole run's events at once. */
export function readRun(events: string) {
    const reader = runReader();
    reader.push(events);
    return reader.result();
}
