// A Dot's agent for tests, built as the app builds one: `DotAgentCore`
// and `DotAgentFactoryCore` over `dotTurnServices`, from a store, workspace
// and config, with the arguments the composition's `DotAgent` and
// `DotAgentFactory` wrappers took before they were dropped.
import { dotTurnServices, type DotAgentConfig } from '../../src/server/composition/app/dot-turns.js';
import type { AppWorkspace as WorkspaceStore } from '../../src/server/composition/workspace-parts.js';
import { DotAgentCore, DotAgentFactoryCore, type DotAgentOptions } from '../../src/server/dots/dot-agent.js';

import type { Store } from './stores.js';

/**
 * The config with Chat Completions unless it names a wire API: the fake
 * models these tests script (`fixtures/model-stream.ts`) speak Chat
 * Completions. Tests of the Responses API (the default) pass `wireApi: undefined`.
 */
export const chatByDefault = <T extends object>(config: T): T & { wireApi: 'chat' | 'responses' } => ({
    wireApi: 'chat',
    ...config,
});

/** `DotAgentCore` with its services built over the store, workspace and config. */
export class DotAgent extends DotAgentCore {
    constructor(
        store: Store,
        workspace: WorkspaceStore,
        config: DotAgentConfig,
        dotId: string,
        channel = false,
        actingUserId?: string,
        options: DotAgentOptions = {},
    ) {
        super(
            dotTurnServices(store, workspace, chatByDefault(config)),
            store,
            workspace,
            chatByDefault(config),
            dotId,
            channel,
            actingUserId,
            options,
        );
    }
}

/** `DotAgentFactoryCore` with its services built over the store, workspace and config. */
export class DotAgentFactory extends DotAgentFactoryCore {
    constructor(
        store: Store,
        workspace: WorkspaceStore,
        config: DotAgentConfig,
        shared: Pick<DotAgentOptions, 'inference' | 'extensions'> = {},
    ) {
        super(
            dotTurnServices(store, workspace, chatByDefault(config)),
            store,
            workspace,
            chatByDefault(config),
            shared,
        );
    }
}
