/**
 * Chat Completions tools with their optional fields shown as optional
 * (`tool-call-recovery`). `@tanstack/openai-base` 1.1.0 sends every tool
 * whose schema fits OpenAI's strict subset as `strict: true`, converted the
 * way strict mode needs it: every property listed as required, and each
 * optional one made nullable (`"type": ["array", "null"]`). A server that
 * honors `strict` constrains the model's output to that schema; an
 * OpenAI-compatible server that doesn't only shows it, and a small model
 * then reads every field as one it must fill, and fills the ones it has no
 * value for with text (`"params": "[]"`, `"maxRows": "10"`).
 *
 * Here each such tool goes out as the library sends a schema outside the
 * strict subset: `strict: false`, with the tool's own JSON Schema, so only
 * the fields the tool requires are required. A `null` a model still sends
 * for an optional field is dropped by the library's own undo of strict
 * mode, as before.
 */

interface WireTool {
    type?: string;
    function?: { name?: string; parameters?: unknown; strict?: boolean };
}

interface RequestTool {
    name: string;
    inputSchema?: unknown;
}

/** The request's tools with each strict one sent as its own schema, not strict. */
export function looseTools(wire: readonly WireTool[], tools: readonly RequestTool[]): WireTool[] {
    return wire.map((tool) => {
        const own = tools.find((candidate) => candidate.name === tool.function?.name)?.inputSchema;
        if (tool.type !== 'function' || !tool.function?.strict || !own || typeof own !== 'object') {
            return tool;
        }
        return { ...tool, function: { ...tool.function, parameters: structuredClone(own), strict: false } };
    });
}

/**
 * The Chat Completions adapter with its tools loose, as above, in
 * `mapOptionsToRequest`, where the library builds the request. The
 * tool-call-recovery tests fail if a new version of the library drops it.
 */
export function withLooseToolSchemas<T extends object>(adapter: T): T {
    type MapStep = (options: { tools?: readonly RequestTool[] }, ...rest: unknown[]) => { tools?: WireTool[] };
    const target = adapter as unknown as { mapOptionsToRequest: MapStep };
    const map = target.mapOptionsToRequest;
    target.mapOptionsToRequest = function (options, ...rest) {
        const request = map.call(this, options, ...rest);
        return request?.tools && options?.tools
            ? { ...request, tools: looseTools(request.tools, options.tools) }
            : request;
    };
    return adapter;
}
