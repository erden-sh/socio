// A permission request in words (board I1, I3, S2): what a tool asks to do, never its raw JSON. The
// broker sends a request two ways: the waiting list's text, the tool's name then its input as JSON
// (`Bash {"command":"git push origin main","description":"Push 2 commits to main"}`), cut at 600
// characters; and the approval's detail, the tool's name and its whole input as the broker prints it.
// Both read into one view: a title, the command (Bash's, in monospace), and the rest as `key: value`
// lines. Pure, so it runs under Node.

/** How a request reads: its title, a command to show in monospace (or null), and the rest as lines. */
export interface RequestView {
    readonly title: string;
    readonly command: string | null;
    readonly lines: readonly RequestLine[];
}

export interface RequestLine {
    readonly key: string;
    readonly value: string;
}

/** A Bash command's first line, at most this many characters, when it has no description. */
export const SHORT_COMMAND = 60;
/** A value in a `key: value` line, at most this many characters. */
export const LINE_VALUE = 200;

const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

type Input = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Input =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const clip = (text: string, most: number) => (text.length <= most ? text : `${text.slice(0, most - 1).trimEnd()}…`);

/** A command's first line, shortened: what a request with no description is titled by. */
export function shortCommand(command: string): string {
    const first = command.trim().split('\n')[0]!.trim();
    const more = command.trim().includes('\n');
    return clip(more ? `${first} …` : first, SHORT_COMMAND);
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

/** A value as one line of words: a string as it is, anything else as compact JSON, cut. */
function valueLine(value: unknown): string {
    const shown = typeof value === 'string' ? value : JSON.stringify(value);
    return clip((shown ?? String(value)).replace(/\s+/g, ' ').trim(), LINE_VALUE);
}

const linesOf = (input: Input, skip: ReadonlySet<string>): RequestLine[] =>
    Object.entries(input)
        .filter(([key, value]) => !skip.has(key) && value !== null && value !== undefined && value !== '')
        .map(([key, value]) => ({ key: key.replaceAll('_', ' '), value: valueLine(value) }));

/** A tool's request in words, from its name and its input (null when the input couldn't be read). */
export function requestView(tool: string, input: Input | null): RequestView {
    const fallback = `${tool} request`;
    if (input === null) {
        return { title: fallback, command: null, lines: [] };
    }
    if (tool === 'Bash') {
        const command = text(input.command);
        const description = text(input.description);
        return {
            title: description ?? (command === null ? fallback : shortCommand(command)),
            command,
            lines: linesOf(input, new Set(['command', 'description'])),
        };
    }
    if (FILE_TOOLS.has(tool)) {
        const path = text(input.file_path) ?? text(input.notebook_path);
        return {
            title: path === null ? fallback : `${tool} ${path}`,
            command: null,
            // What it writes is in the details on the computer: the path says where.
            lines: [],
        };
    }
    if (tool === 'WebFetch') {
        const url = text(input.url);
        return {
            title: url === null ? fallback : `Fetch ${url}`,
            command: null,
            lines: linesOf(input, new Set(['url'])),
        };
    }
    return { title: fallback, command: null, lines: linesOf(input, new Set()) };
}

/** A JSON object's text read, or null (not JSON, not an object, or cut off). */
function readObject(json: string): Input | null {
    try {
        const value: unknown = JSON.parse(json);
        return isRecord(value) ? value : null;
    } catch {
        return null;
    }
}

/** One string field read out of JSON that may be cut off before its end (the list's 600 characters). */
function fieldOf(json: string, name: string): string | null {
    const found = new RegExp(`"${name}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(json);
    if (found === null) {
        return null;
    }
    try {
        return JSON.parse(`"${found[1]}"`) as string;
    } catch {
        return null;
    }
}

const TOOL_TEXT = /^([A-Za-z][\w.:-]*)\s+(\{[\s\S]*)$/;

/**
 * A request from the waiting list's text, `<tool> <input as JSON>`. Input cut off at the list's limit
 * still gives the fields it holds whole; text that isn't a tool and JSON reads as itself, the title.
 */
export function requestFromText(raw: string): RequestView {
    const match = TOOL_TEXT.exec(raw.trim());
    if (match === null) {
        return { title: raw, command: null, lines: [] };
    }
    const tool = match[1]!;
    const json = match[2]!;
    const whole = readObject(json);
    if (whole !== null) {
        return requestView(tool, whole);
    }
    // Cut off: only the fields that came whole.
    const partial: Record<string, string> = {};
    for (const name of ['description', 'command', 'file_path', 'notebook_path', 'url']) {
        const value = fieldOf(json, name);
        if (value !== null) {
            partial[name] = value;
        }
    }
    const view = requestView(tool, partial);
    return { ...view, lines: [] };
}

/** A request from the approval's detail: its tool and its whole input as the broker prints it. */
export function requestFromDetail(tool: string, input: string): RequestView {
    const object = readObject(input.trim());
    if (object !== null) {
        return requestView(tool, object);
    }
    // Not a JSON object: the input as it is, one line, under the tool's name.
    const shown = input.trim();
    return {
        title: `${tool} request`,
        command: null,
        lines: shown === '' ? [] : [{ key: 'input', value: clip(shown.replace(/\s+/g, ' '), LINE_VALUE) }],
    };
}
