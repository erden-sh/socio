import { endpointOf, type EndpointSource } from '@socio/foundation/inference/endpoints';
import { oneShotReply, postOneShot, wireApiOf } from '@socio/foundation/inference/one-shot';

import type { ClassifyProvider, ProviderReply } from './contract.js';

/**
 * The `workspace` provider (CB-198): the workspace's own model, the
 * default shared backend, as titles, triage and Learning use it, on its
 * wire API (Responses or Chat Completions). Its version is the backend's model name: another
 * model is another version, which needs its own evaluation. The answer
 * is asked for as plain JSON in the reply (some servers reject
 * `response_format`); the seam validates it.
 */
export function workspaceProvider(
    endpoint: EndpointSource,
    fetchImpl: typeof fetch = (...args) => fetch(...args),
): ClassifyProvider {
    return {
        id: 'workspace',
        async version() {
            return (await endpointOf(endpoint))?.model || undefined;
        },
        async complete(request): Promise<ProviderReply> {
            const found = await endpointOf(endpoint);
            if (!found) {
                throw new Error('No shared backend is set up.');
            }
            const response = await postOneShot(
                found,
                {
                    ...found.titleModelOptions,
                    model: found.model,
                    max_completion_tokens: request.maxTokens,
                    messages: [
                        { role: 'system', content: request.system },
                        { role: 'user', content: request.user },
                    ],
                },
                { fetchImpl, signal: request.signal, redirect: 'error' },
            );
            if (!response.ok) {
                throw Object.assign(new Error('The model could not be reached.'), {
                    status: response.status,
                });
            }
            const reply = oneShotReply(await response.json(), wireApiOf(found));
            const count = (value: unknown) =>
                typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
            return {
                text: reply.text,
                inputTokens: count(reply.usage.inputTokens),
                outputTokens: count(reply.usage.outputTokens),
                // OpenRouter-style servers report the call's cost; others don't.
                costUsd: count(reply.usage.cost),
            };
        },
    };
}
