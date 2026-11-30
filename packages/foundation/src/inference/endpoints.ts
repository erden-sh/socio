/**
 * Where one-shot model requests (titles, learning, classification) find
 * their OpenAI-compatible endpoint. Moved from the server's
 * `inference/contract.ts` and `inference/openai-compatible.ts`
 * (the contract re-exports it). Server-only: an endpoint holds its API key.
 */
import type { WireApi } from '@socio/shared/inference';

/**
 * An OpenAI-compatible endpoint, for one-shot requests (titles, learning).
 * The name is historical: `wireApi` says whether it speaks Responses (the
 * default when absent) or Chat Completions; `one-shot.ts` sends either.
 */
export interface ChatCompletionsEndpoint {
    baseUrl: string;
    apiKey?: string;
    model: string;
    maxCompletionTokens?: number;
    titleModelOptions?: Record<string, unknown>;
    /** Responses when absent. */
    wireApi?: WireApi;
}

/**
 * The model settings `modelSettingsFromEnv` reads: these fields of the
 * server's `PlatformConfig`, with the same types.
 */
export interface ModelSettings {
    baseUrl: string;
    apiKey?: string;
    model?: string;
    /** Includes reasoning tokens on reasoning models. */
    maxCompletionTokens?: number;
    /** Extra request fields for title requests, e.g. to skip thinking. */
    titleModelOptions?: Record<string, unknown>;
    /** `OPENAI_WIRE_API`: `chat` only when set so; Responses otherwise. */
    wireApi?: WireApi;
    /** Whether the model takes image input. */
    acceptsImages?: boolean;
    /** Most recent images a request keeps. */
    maxImages?: number;
    /** The model's context window in tokens. */
    contextWindow?: number;
}

/** The Chat Completions endpoint of fixed settings, if complete. */
export function settingsEndpoint(settings: Partial<ModelSettings>): ChatCompletionsEndpoint | undefined {
    if (!settings.baseUrl || !settings.model) {
        return undefined;
    }
    return {
        baseUrl: settings.baseUrl,
        apiKey: settings.apiKey,
        model: settings.model,
        maxCompletionTokens: settings.maxCompletionTokens,
        titleModelOptions: settings.titleModelOptions,
        ...(settings.wireApi ? { wireApi: settings.wireApi } : {}),
    };
}

/**
 * Where one-shot requests (titles, learning analysis) find their endpoint:
 * looked up per request (the platform passes the default shared backend's),
 * or fixed model settings (tests, stand-alone use).
 */
export type EndpointSource =
    | (() => ChatCompletionsEndpoint | undefined | Promise<ChatCompletionsEndpoint | undefined>)
    | Partial<ModelSettings>;
export const endpointOf = async (source: EndpointSource): Promise<ChatCompletionsEndpoint | undefined> =>
    typeof source === 'function' ? source() : settingsEndpoint(source);
