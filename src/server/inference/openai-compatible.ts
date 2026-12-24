import { openaiCompatibleText } from '@tanstack/ai-openai/compatible';
import { z } from 'zod';

import { safeFailure } from '@socio/foundation/observability/failures';
import { withLengthFinish } from '@socio/foundation/turns/output-limit';
import { withReasoningLifecycle } from '@socio/foundation/turns/reasoning-lifecycle';
import { withNumberedToolCalls } from '@socio/foundation/turns/tool-call-args';
import { withToolCallExtras } from '@socio/foundation/turns/tool-call-extras';
import { withLooseToolSchemas } from '@socio/foundation/turns/tool-schemas';
import type { InferenceCapabilities, WireApi } from '@socio/shared/inference';
import { DEFAULT_WIRE_API, OPENAI_COMPATIBLE, WIRE_APIS } from '@socio/shared/inference';
import { withReasoningOutput } from '@socio/shared/reasoning-output';

import type {
    ChatCompletionsEndpoint,
    InferenceModel,
    InferenceResolver,
    ModelSettings,
    SettingsInferenceShape,
} from './contract.js';
import { openAIResponsesAdapter } from './openai-responses.js';
import type { BackendFields } from './store.js';

/** The completion cap of a Dot turn when the backend sets none. */
export const DEFAULT_MAX_COMPLETION_TOKENS = 2200;

/**
 * The model of an OpenAI-compatible endpoint, on its wire API: the
 * Responses API (`openAIResponsesAdapter`) unless it is `chat`, which is
 * the Chat Completions path through TanStack AI as it always was. Without a
 * key the SDK, which needs one, gets a placeholder; keyless servers ignore
 * it.
 */
export function openAICompatibleModel(endpoint: {
    source: InferenceModel['source'];
    label: string;
    baseUrl: string;
    model: string;
    apiKey?: string;
    capabilities: InferenceCapabilities;
    titleModelOptions?: Record<string, unknown>;
    /** Responses when absent. */
    wireApi?: WireApi;
}): InferenceModel {
    const { baseUrl, model, apiKey, capabilities } = endpoint;
    const wireApi = endpoint.wireApi ?? DEFAULT_WIRE_API;
    const chatCompletions: ChatCompletionsEndpoint = {
        baseUrl,
        apiKey,
        model,
        maxCompletionTokens: capabilities.maxCompletionTokens,
        titleModelOptions: endpoint.titleModelOptions,
        wireApi,
    };
    const cap = capabilities.maxCompletionTokens ?? DEFAULT_MAX_COMPLETION_TOKENS;
    if (wireApi === 'responses') {
        return {
            source: endpoint.source,
            label: endpoint.label,
            model,
            capabilities,
            // As on Chat Completions: a turn retries itself (`maxRetries: 0`).
            // The reasoning a self-hosted server streams (vLLM's
            // `reasoning_text`) is its raw thinking (CB-185).
            adapter: (options) =>
                withReasoningOutput(
                    openAIResponsesAdapter({
                        model,
                        baseUrl,
                        apiKey,
                        maxRetries: options?.maxRetries ?? 1,
                        // The reasoning before each tool call, kept with the run
                        // for a turn that continues later (as Gemini's signatures).
                        toolCallExtras: options?.toolCallExtras,
                    }),
                    'raw',
                ),
            modelOptions: { max_output_tokens: cap },
            maxOutputTokens: cap,
            chatCompletions,
        };
    }
    return {
        source: endpoint.source,
        label: endpoint.label,
        model,
        capabilities,
        // A turn's own retries replace the client's (`maxRetries: 0`); the one-shot
        // callers (approvals, notes) keep its one.
        // Reasoning these servers stream is the model's own thinking
        // (`reasoning_content`, `<think>`): `raw` (CB-185). Its events are
        // kept well formed last, over what the other wrappers pass on.
        adapter: (options) =>
            withReasoningOutput(
                withReasoningLifecycle(
                    withLengthFinish(
                        withNumberedToolCalls(
                            // Each tool call's provider data (Gemini's thought
                            // signature), sent back with the call to this endpoint.
                            withToolCallExtras(
                                looseWhen(
                                    options?.looseToolSchemas,
                                    openaiCompatibleText(model, {
                                        apiKey: apiKey || 'unused',
                                        baseURL: baseUrl,
                                        api: 'chat-completions',
                                        maxRetries: options?.maxRetries ?? 1,
                                    }),
                                ),
                                baseUrl,
                                options?.toolCallExtras,
                            ),
                        ),
                    ),
                ),
                'raw',
            ),
        modelOptions: {
            max_completion_tokens: cap,
        },
        maxOutputTokens: cap,
        chatCompletions,
    };
}

/** The adapter with its tools' own schemas (`tool-call-recovery`), when the turn's person has it. */
const looseWhen = <T extends object>(loose: boolean | undefined, adapter: T): T =>
    loose ? withLooseToolSchemas(adapter) : adapter;

/** The first backend's fields from the environment's model settings. */
export function backendFromSettings(settings: ModelSettings): BackendFields {
    return {
        kind: OPENAI_COMPATIBLE,
        label: settings.model ? `Self-hosted (${settings.model})` : 'Self-hosted',
        enabled: true,
        config: {
            baseUrl: settings.baseUrl,
            model: settings.model ?? '',
            ...(settings.titleModelOptions ? { titleModelOptions: settings.titleModelOptions } : {}),
            // Not stored: a backend without an explicit choice follows
            // OPENAI_WIRE_API, so the variable keeps applying to it.
        },
        capabilities: capabilitiesOf(settings),
        apiKey: settings.apiKey || null,
    };
}

const capabilitiesOf = (settings: ModelSettings): InferenceCapabilities => ({
    acceptsImages: !!settings.acceptsImages,
    ...(settings.maxImages ? { maxImages: settings.maxImages } : {}),
    ...(settings.maxCompletionTokens ? { maxCompletionTokens: settings.maxCompletionTokens } : {}),
    ...(settings.contextWindow ? { contextWindow: settings.contextWindow } : {}),
});

/**
 * A fixed resolver from model settings, for code that runs without the
 * platform's registry (tests, stand-alone agents). Needs all of URL, key and
 * model, as the environment did; otherwise every turn is `not_configured`.
 */
export function settingsInference(settings: ModelSettings): InferenceResolver {
    return {
        resolve: async () =>
            settings.baseUrl && settings.apiKey && settings.model
                ? {
                      ok: true,
                      model: openAICompatibleModel({
                          source: { type: 'shared', backendId: 'settings' },
                          label: settings.model,
                          baseUrl: settings.baseUrl,
                          model: settings.model,
                          apiKey: settings.apiKey,
                          capabilities: capabilitiesOf(settings),
                          titleModelOptions: settings.titleModelOptions,
                          wireApi: settings.wireApi,
                      }),
                  }
                : { ok: false, reason: 'not_configured' },
    };
}

/** The contract's `SettingsInference`: `settingsInference`, as it is. */
export const settingsResolvers: SettingsInferenceShape = { resolver: settingsInference };

const positive = (max: number) => z.number().int().min(1).max(max);

/** An operator's create or edit of an `openai-compatible` backend. */
export const backendInput = z
    .object({
        label: z.string().trim().min(1).max(80),
        enabled: z.boolean().optional(),
        baseUrl: z
            .string()
            .trim()
            .max(2048)
            .url()
            .refine((value) => /^https?:\/\//i.test(value), 'http(s) only'),
        model: z.string().trim().min(1).max(200),
        apiKey: z.string().trim().max(4096).nullable().optional(),
        acceptsImages: z.boolean().optional(),
        maxImages: positive(32).nullable().optional(),
        maxCompletionTokens: positive(1_000_000).nullable().optional(),
        contextWindow: z.number().int().min(1_024).max(10_000_000).nullable().optional(),
        titleModelOptions: z.record(z.string(), z.unknown()).nullable().optional(),
        wireApi: z
            .enum(WIRE_APIS as [WireApi, ...WireApi[]])
            .nullable()
            .optional(),
    })
    .strict();

export function fieldsOf(input: z.infer<typeof backendInput>, enabled: boolean): BackendFields {
    return {
        kind: OPENAI_COMPATIBLE,
        label: input.label,
        enabled: input.enabled ?? enabled,
        config: {
            baseUrl: input.baseUrl,
            model: input.model,
            ...(input.titleModelOptions ? { titleModelOptions: input.titleModelOptions } : {}),
            ...(input.wireApi ? { wireApi: input.wireApi } : {}),
        },
        capabilities: {
            acceptsImages: !!input.acceptsImages,
            ...(input.maxImages ? { maxImages: input.maxImages } : {}),
            ...(input.maxCompletionTokens ? { maxCompletionTokens: input.maxCompletionTokens } : {}),
            ...(input.contextWindow ? { contextWindow: input.contextWindow } : {}),
        },
        // An empty key field is "no change"; null removes the key.
        apiKey: input.apiKey === '' ? undefined : input.apiKey,
    };
}

/** What the Test says when a backend set to Responses has no `/responses`. */
export const NO_RESPONSES_API = "This provider doesn't support the Responses API; set API to Chat completions.";

/**
 * The operator's "Test": `GET <baseUrl>/models` with the key, 10 s at most;
 * on a backend set to Responses, then a tiny `POST <baseUrl>/responses`
 * (16 output tokens at most, not stored), which says whether the provider
 * has the Responses API. Only ever run when an operator asks. Reports the
 * status and whether the model is listed; never the server's own text.
 */
export async function probeBackend(
    endpoint: { baseUrl: string; model: string; apiKey?: string; wireApi?: WireApi },
    fetchImpl: typeof fetch,
): Promise<{ ok: boolean; detail: string }> {
    const models = await probeModels(endpoint, fetchImpl);
    if (!models.ok || (endpoint.wireApi ?? DEFAULT_WIRE_API) !== 'responses') {
        return models;
    }
    const responses = await probeResponses(endpoint, fetchImpl);
    return responses.ok ? { ok: true, detail: `${models.detail} ${responses.detail}` } : responses;
}

const base = (baseUrl: string) => baseUrl.replace(/\/$/, '');
const authorization = (apiKey?: string): Record<string, string> =>
    apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
const refusedKey = (status: number) => `The server refused the key (HTTP ${status}).`;

async function probeModels(
    endpoint: { baseUrl: string; model: string; apiKey?: string },
    fetchImpl: typeof fetch,
): Promise<{ ok: boolean; detail: string }> {
    try {
        const response = await fetchImpl(`${base(endpoint.baseUrl)}/models`, {
            headers: authorization(endpoint.apiKey),
            signal: AbortSignal.timeout(10_000),
            redirect: 'error',
        });
        if (!response.ok) {
            return {
                ok: false,
                detail:
                    response.status === 401 || response.status === 403
                        ? refusedKey(response.status)
                        : `The server answered HTTP ${response.status}.`,
            };
        }
        const body = (await response.json().catch(() => null)) as {
            data?: { id?: unknown }[];
        } | null;
        const ids = Array.isArray(body?.data)
            ? body.data.map((entry) => entry?.id).filter((id) => typeof id === 'string')
            : undefined;
        if (!ids) {
            return { ok: true, detail: 'Reachable.' };
        }
        return ids.includes(endpoint.model)
            ? { ok: true, detail: `Reachable; ${endpoint.model} is listed.` }
            : {
                  ok: false,
                  detail: `Reachable, but ${endpoint.model} is not among its ${ids.length} models.`,
              };
    } catch (error) {
        return {
            ok: false,
            detail: `Could not reach the server (${safeFailure(error)}).`,
        };
    }
}

/** Statuses a server answers for a path it doesn't have. */
const NO_ROUTE = new Set([404, 405, 501]);

async function probeResponses(
    endpoint: { baseUrl: string; model: string; apiKey?: string },
    fetchImpl: typeof fetch,
): Promise<{ ok: boolean; detail: string }> {
    try {
        const response = await fetchImpl(`${base(endpoint.baseUrl)}/responses`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authorization(endpoint.apiKey) },
            body: JSON.stringify({
                model: endpoint.model,
                input: 'Reply with OK.',
                max_output_tokens: 16,
                store: false,
            }),
            signal: AbortSignal.timeout(30_000),
            redirect: 'error',
        });
        await response.body?.cancel().catch(() => {});
        if (response.ok) {
            return { ok: true, detail: 'The Responses API answers.' };
        }
        if (NO_ROUTE.has(response.status)) {
            return { ok: false, detail: NO_RESPONSES_API };
        }
        return {
            ok: false,
            detail:
                response.status === 401 || response.status === 403
                    ? refusedKey(response.status)
                    : `The Responses API answered HTTP ${response.status}. If this provider doesn't support it, set API to Chat completions.`,
        };
    } catch (error) {
        return {
            ok: false,
            detail: `Could not reach the Responses API (${safeFailure(error)}).`,
        };
    }
}
