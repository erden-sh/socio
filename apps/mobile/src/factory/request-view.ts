// A permission request in words (board I1, I3, S2): what a tool asks to do, never its raw JSON. The
// broker sends a request two ways: the waiting list's text, the tool's name then its input as JSON
// (`Bash {"command":"git push origin main","description":"Push 2 commits to main"}`), cut at 600
// characters; and the approval's detail, the tool's name and its whole input as the broker prints it.
// Both read into one view: a title, the command (Bash's, in monospace), and the rest as `key: value`
// lines. Pure, so it runs under Node.

/**
 * How a request reads: its title, a command to show in monospace (or null), the rest as lines, and the
 * input whole as the broker printed it (null when only the list's clipped text is known).
 */
export interface RequestView {
    readonly title: string;
    readonly command: string | null;
    readonly lines: readonly RequestLine[];
    readonly full: string | null;
}

/** A field of the input: its name as sent, and its value exactly (a string as it is, else JSON). */
export interface RequestLine {
    readonly key: string;
    readonly value: string;
}

/** A Bash command's first line, at most this many characters, when it has no description. */
export const SHORT_COMMAND = 60;

const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

type Input = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Input =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/** A command's first line, shortened: what a request with no description is titled by (a title only). */
export function shortCommand(command: string): string {
    const lines = command.trim().split('\n');
    const first = lines[0]!.trim();
    const shown = lines.length > 1 ? `${first} …` : first;
    return shown.length <= SHORT_COMMAND ? shown : `${shown.slice(0, SHORT_COMMAND - 1).trimEnd()}…`;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

// Values are never rewritten: a string shows exactly, spaces and line breaks included, and anything
// else as its JSON, whose strings keep theirs. The screen wraps them; a card caps its lines.
const valueOf = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value));

const linesOf = (input: Input, skip: ReadonlySet<string>): RequestLine[] =>
    Object.entries(input)
        .filter(([key, value]) => !skip.has(key) && value !== null && value !== undefined && value !== '')
        .map(([key, value]) => ({ key, value: valueOf(value) }));

/** A tool's request in words, from its name and its input (null when the input couldn't be read). */
export function requestView(tool: string, input: Input | null, full: string | null = null): RequestView {
    const fallback = `${tool} request`;
    if (input === null) {
        return { title: fallback, command: null, lines: [], full };
    }
    if (tool === 'Bash') {
        const command = text(input.command);
        const description = text(input.description);
        return {
            title: description ?? (command === null ? fallback : shortCommand(command)),
            command,
            lines: linesOf(input, new Set(['command', 'description'])),
            full,
        };
    }
    if (FILE_TOOLS.has(tool)) {
        const pathKey = text(input.file_path) === null ? 'notebook_path' : 'file_path';
        const path = text(input[pathKey]);
        return {
            title: path === null ? fallback : `${tool} ${path}`,
            command: null,
            // What it writes stays in the lines: two changes to one file never read alike.
            lines: linesOf(input, new Set(path === null ? [] : [pathKey])),
            full,
        };
    }
    if (tool === 'WebFetch') {
        const url = text(input.url);
        return {
            title: url === null ? fallback : `Fetch ${url}`,
            command: null,
            lines: linesOf(input, new Set(url === null ? [] : ['url'])),
            full,
        };
    }
    return { title: fallback, command: null, lines: linesOf(input, new Set()), full };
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

/**
 * The fields that came whole in a JSON object cut off before its end (the list's 600 characters):
 * the object closed after its last complete top-level field, a value cut just before its comma
 * included. Empty when not even one came whole.
 */
export function wholeFields(json: string): Input {
    const ends: number[] = [];
    let depth = 0;
    let quoted = false;
    for (let at = 0; at < json.length; at += 1) {
        const char = json[at];
        if (quoted) {
            if (char === '\\') {
                at += 1;
            } else if (char === '"') {
                quoted = false;
            }
        } else if (char === '"') {
            quoted = true;
        } else if (char === '{' || char === '[') {
            depth += 1;
        } else if (char === '}' || char === ']') {
            depth -= 1;
        } else if (char === ',' && depth === 1) {
            ends.push(at);
        }
    }
    // Cut right after a value that can't go on (a closed string, object or array, or a literal), with
    // no comma yet: that value came whole too. A number might be cut mid-digits, so it never counts.
    const trimmed = json.trimEnd();
    if (!quoted && depth === 1 && /(["}\]]|true|false|null)$/.test(trimmed)) {
        ends.push(trimmed.length);
    }
    for (const end of ends.reverse()) {
        const read = readObject(`${json.slice(0, end)}}`);
        if (read !== null) {
            return read;
        }
    }
    return {};
}

const TOOL_TEXT = /^([A-Za-z][\w.:-]*)\s+(\{[\s\S]*)$/;

/** Whether text is the broker's `<tool> <input as JSON>`, not a sentence of its own. */
export const isToolText = (raw: string): boolean => TOOL_TEXT.test(raw.trim());

/**
 * A request from the waiting list's text, `<tool> <input as JSON>`. Input cut off at the list's limit
 * still gives the fields it holds whole; text that isn't a tool and JSON reads as itself, the title.
 */
export function requestFromText(raw: string): RequestView {
    const match = TOOL_TEXT.exec(raw.trim());
    if (match === null) {
        return { title: raw, command: null, lines: [], full: null };
    }
    const tool = match[1]!;
    const json = match[2]!;
    return requestView(tool, readObject(json) ?? wholeFields(json));
}

/** A request from the approval's detail: its tool and its whole input as the broker prints it. */
export function requestFromDetail(tool: string, input: string): RequestView {
    const object = readObject(input.trim());
    if (object !== null) {
        return requestView(tool, object, input);
    }
    // Not a JSON object: a Bash input is its command; any other, the input exactly as it came.
    if (tool === 'Bash' && input.trim() !== '') {
        return { title: shortCommand(input), command: input, lines: [], full: input };
    }
    return {
        title: `${tool} request`,
        command: null,
        lines: input.trim() === '' ? [] : [{ key: 'input', value: input }],
        full: input,
    };
}

/**
 * A task's approval (factory-332): its request in words from the detail once loaded, else from the
 * list's text. When the broker wrote a sentence of its own ("Push 3 commits to …"), that stays the
 * title; the tool's JSON never is.
 */
export function taskRequest(
    text: string,
    detail: { readonly tool: string; readonly input: string } | null,
): RequestView {
    const sentence = text.trim() !== '' && !isToolText(text);
    if (detail === null) {
        return requestFromText(text);
    }
    const view = requestFromDetail(detail.tool, detail.input);
    if (!sentence) {
        return view;
    }
    // The sentence takes the title's place, so what the title said (a path, a URL, a description)
    // comes back as a line: only the command, shown as itself, isn't repeated (Sol r1 on #467).
    const object = readObject(detail.input.trim());
    const lines =
        object === null
            ? view.lines
            : linesOf(object, new Set(detail.tool === 'Bash' && view.command !== null ? ['command'] : []));
    return { ...view, title: text, lines };
}

/** A request said in one go, for a screen reader or a hint: its title, command and fields. */
export function requestWords(view: RequestView): string {
    return [view.title, view.command, ...view.lines.map((line) => `${line.key}: ${line.value}`)]
        .filter((part): part is string => part !== null && part !== '')
        .join('. ');
}
