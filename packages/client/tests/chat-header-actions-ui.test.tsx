// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { modelChoiceKey, type ModelChoice } from '@socio/shared/inference';
import type { Conversation, Dot } from '@socio/shared/types';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// The live chat's CopilotKit agent, as far as its header uses it.
const agent = vi.hoisted(() => ({
    messages: [] as unknown[],
    addMessage: vi.fn(),
    subscribe: () => ({ unsubscribe: () => {} }),
}));
const copilotkit = vi.hoisted(() => ({
    subscribe: () => ({ unsubscribe: () => {} }),
    connectAgent: vi.fn(async () => undefined),
    runAgent: vi.fn(async () => ({ newMessages: [] })),
    stopAgent: vi.fn(),
}));
vi.mock('@copilotkit/react-core/v2', () => ({
    useAgent: () => ({ agent, isReady: true }),
    useCopilotKit: () => ({ copilotkit }),
    useRenderTool: () => {},
    useHumanInTheLoop: () => {},
    CopilotChatToolCallsView: () => null,
}));

const { Chat } = await import('../src/modules/chat/Chat');
const { PanelHeader } = await import('../src/modules/chat/chat-chrome');
const { PendingChatActions } = await import('../src/modules/chat/ChatHeaderActions');

const dot: Dot = {
    id: 'd1',
    spaceId: 's1',
    spaceIds: ['s1'],
    name: 'Dot',
    instructions: 'Dot helps.',
    researchAllowed: false,
    memoryAllowed: false,
    createdAt: 1,
};
const thread: Conversation = { id: 'c1', dotId: 'd1', ownerId: 'alice', title: 'Chat', createdAt: 1 };
const choice: ModelChoice = { source: 'shared', backendId: 'b1' };
const models = {
    options: [{ key: modelChoiceKey(choice), group: 'Provider', label: 'Model', available: true, choice }],
    automatic: 'Model',
};

let root: Root | undefined;
let host: HTMLElement | undefined;
beforeEach(() => {
    Element.prototype.scrollIntoView = () => {};
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
        Response.json(String(url).includes('/me/inference/options') ? models : null),
    );
});
afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

async function render(node: React.ReactNode) {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(node));
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    return host;
}

/** The header's controls in order: what each is, and whether it can act. */
const controls = (view: HTMLElement) =>
    [...view.querySelectorAll<HTMLElement>('[data-slot="chat-header-actions"] button')].map((button) => ({
        label: button.getAttribute('aria-label'),
        disabled: button.hasAttribute('disabled'),
    }));

it('shows the same header controls before and after the first message (CB-584 review)', async () => {
    // Before: the panel's header with the actions waiting for a conversation, as Ask a socio shows it.
    const before = controls(
        await render(
            <PanelHeader
                lead={<span>Dot</span>}
                actions={<PendingChatActions placement="page" dot={dot} model={null} onModel={() => {}} />}
            />,
        ),
    );
    act(() => root?.unmount());
    host?.remove();
    // After: the live chat in the same panel.
    const after = controls(
        await render(
            <Chat
                thread={thread}
                dot={dot}
                placement="page"
                onConsumed={() => {}}
                voiceReady={false}
                calls={[]}
                paused={false}
                onSaved={() => {}}
                onSchedule={() => {}}
            />,
        ),
    );
    expect(before.map((control) => control.label)).toEqual([
        'Model for this chat',
        'Save conversation as page',
        'Schedule a task in this conversation',
        'Start voice call',
    ]);
    expect(after.map((control) => control.label)).toEqual(before.map((control) => control.label));
    // Before there is a conversation, the model picker works and the rest wait for it.
    expect(before.map((control) => control.disabled)).toEqual([false, true, true, true]);
    expect(after.slice(1, 3).map((control) => control.disabled)).toEqual([false, false]);
});

it('shows the default model, disabled, where the picker cannot act yet', async () => {
    const view = await render(<PanelHeader actions={<PendingChatActions placement="page" dot={dot} model={null} />} />);
    // The picker without a handler shows the default model, disabled.
    const [picker] = controls(view);
    expect(picker).toEqual({ label: 'Model for this chat', disabled: true });
    expect(view.querySelector('[data-slot="model-picker-label"]')?.textContent).toContain('Model');
});
