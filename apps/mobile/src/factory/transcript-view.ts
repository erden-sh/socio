import type { TranscriptItem } from '../net/factory/transcript';
import type { SymbolName } from '../ui/symbols';

import { ago } from './waiting-view';

// What an interactive session's screen says about its transcript (board S2 and S5), without React
// Native, so Node tests hold it: the person's and the model's messages, and the tool calls between
// them as compact rows, each a run of calls of one kind ("Ran 3 commands", "Edited 2 files +42 −7"),
// which open their details: the input, the output or the diff, cut to a phone's worth and copyable.

export const NOTHING_YET = 'Nothing has happened in this session yet.';
/** Over a session's page until its transcript's first answer: it never opens blank (the 6053 feedback). */
export const READING_TRANSCRIPT = 'Reading the transcript…';
export const EARLIER = 'Show earlier messages';
export const EARLIER_HINT = 'Reads the messages before these';
export const TURN_FAILED = 'Turn failed';
export const REPLY_PLACEHOLDER = 'Reply or steer…';

/** The bar's line under the session's name: "Needs you · Claude main", or the state alone. */
export function liveSubtitle(state: string, account: string | null): string {
    return account === null ? state : `${state} · ${account}`;
}
export const UNREADABLE = (count: number) =>
    count === 1
        ? 'One item of this session could not be read by this version of the app.'
        : `${count} items of this session could not be read by this version of the app.`;

/** What a run of tool calls is, by its tools: each kind has its icon and its words. */
export type ToolKind = 'command' | 'edit' | 'read' | 'search' | 'web' | 'agent' | 'plan' | 'other';

const KINDS: Readonly<Record<string, ToolKind>> = {
    Bash: 'command',
    BashOutput: 'command',
    KillShell: 'command',
    Edit: 'edit',
    MultiEdit: 'edit',
    Write: 'edit',
    NotebookEdit: 'edit',
    Read: 'read',
    NotebookRead: 'read',
    Grep: 'search',
    Glob: 'search',
    LS: 'search',
    WebFetch: 'web',
    WebSearch: 'web',
    Task: 'agent',
    Agent: 'agent',
    TodoWrite: 'plan',
};

export const TOOL_ICONS: Readonly<Record<ToolKind, SymbolName>> = {
    command: 'terminal',
    edit: 'file-pen',
    read: 'file-text',
    search: 'search',
    web: 'globe',
    agent: 'users',
    plan: 'list-todo',
    other: 'wrench',
};

export interface ToolResult {
    readonly text: string;
    /** The broker cut it. */
    readonly more: boolean;
    readonly error: boolean;
    readonly at: number | null;
}

export interface ToolCall {
    readonly id: string;
    /** The tool's name as the transcript has it (`Bash`, `mcp__docs__search`). */
    readonly name: string;
    /** Its name in words: an MCP tool's own part (`search`). */
    readonly shownName: string;
    readonly kind: ToolKind;
    /** The input as JSON text, as the broker sent it. */
    readonly input: string;
    /** That input read as an object, or null (cut by the broker, or not an object). */
    readonly args: Readonly<Record<string, unknown>> | null;
    readonly inputCut: boolean;
    readonly result: ToolResult | null;
    /** Its turn ended with no result for it (stopped, interrupted): it isn't running anymore. */
    readonly ended: boolean;
    readonly at: number | null;
}

export interface ToolGroup {
    readonly key: string;
    readonly kind: ToolKind;
    readonly icon: SymbolName;
    readonly calls: readonly ToolCall[];
    /** "Ran 3 commands". */
    readonly title: string;
    /** What they acted on: the first command, the files, the patterns; "" when nothing says. */
    readonly detail: string;
    /**
     * Lines the edits that went through added and removed; null for other kinds, when none went through,
     * or when an input can't say what changed (see `editCounts`).
     */
    readonly added: number | null;
    readonly removed: number | null;
    /** Calls whose result is the tool's own failure. */
    readonly failed: number;
    /** Calls with no result yet, in a turn that hasn't ended. */
    readonly running: number;
    /** Calls with no result in a turn that ended. */
    readonly unfinished: number;
    /** From the first call to the last result, in milliseconds, or null when unknown or under a second. */
    readonly tookMs: number | null;
}

export type TranscriptRow =
    | {
          readonly kind: 'message';
          readonly key: string;
          readonly who: 'user' | 'assistant';
          readonly text: string;
          readonly more: boolean;
      }
    | { readonly kind: 'tools'; readonly key: string; readonly group: ToolGroup }
    | {
          readonly kind: 'image';
          readonly key: string;
          /** The person's picture sits on their side; a tool's at full width, under its call's card. */
          readonly who: 'user' | 'tool';
          readonly image: string | null;
          readonly width: number | null;
          readonly height: number | null;
          readonly tooLarge: boolean;
      }
    | { readonly kind: 'note'; readonly key: string; readonly text: string; readonly failed: boolean };

export const CUT_MESSAGE = 'The factory sent the start of this message only.';
export const IMAGE_TOO_LARGE = 'Image too large to show';
export const IMAGE_CANT_SHOW = "Image can't be shown";

/** The longest side of a picture's thumbnail in the transcript, in points. */
export const THUMB_MAX = 240;

/**
 * A thumbnail's size from the picture's own (its aspect kept, its longer side at most THUMB_MAX and
 * at most `room` wide, never larger than the picture); a square when the broker read no size.
 */
export function thumbSize(
    width: number | null,
    height: number | null,
    room: number,
): { readonly width: number; readonly height: number } {
    const most = Math.max(1, Math.min(THUMB_MAX, room));
    if (width === null || height === null) {
        return { width: Math.min(160, most), height: Math.min(160, most) };
    }
    const scale = Math.min(1, most / Math.max(width, height), room / width);
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

const shownNameOf = (name: string) => {
    const parts = name.split('__');
    return parts.length >= 3 && parts[0] === 'mcp' ? parts.slice(2).join('__') : name;
};

function argsOf(input: string): Readonly<Record<string, unknown>> | null {
    try {
        const parsed: unknown = JSON.parse(input);
        return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null;
    } catch {
        return null;
    }
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);
const firstLine = (value: string) =>
    value
        .split('\n')
        .find((line) => line.trim() !== '')
        ?.trim() ?? '';
const baseName = (path: string) => path.replace(/\/+$/, '').split('/').pop() ?? path;
const plural = (count: number, one: string, many: string) => (count === 1 ? one : many.replace('#', String(count)));

/** The path a file tool acted on, or null. */
export function pathOf(call: Pick<ToolCall, 'args'>): string | null {
    return text(call.args?.file_path) ?? text(call.args?.notebook_path) ?? text(call.args?.path);
}

/**
 * The rows for a transcript's items: messages, notes, and each run of tool calls of one kind as one
 * row, its results paired by `tool_use_id` (a result read before its call, on a page not read yet,
 * waits for it). Turn ends that went well show nothing; a failed one says so.
 */
export function transcriptRows(items: readonly TranscriptItem[]): readonly TranscriptRow[] {
    const results = new Map<string, ToolResult>();
    for (const item of items) {
        if (item.kind === 'tool-result' && item.toolUseId !== null) {
            results.set(item.toolUseId, { text: item.text, more: item.more, error: item.error, at: item.at });
        }
    }
    // A call with no result before the last turn end isn't running: its turn ended without one.
    let lastEnd = -1;
    items.forEach((item, index) => {
        if (item.kind === 'turn-end') {
            lastEnd = index;
        }
    });
    const rows: TranscriptRow[] = [];
    let open: { key: string; kind: ToolKind; name: string; calls: ToolCall[] } | null = null;
    // A tool's pictures show under the card of the run that holds their call (by `tool_use_id`), wherever
    // its result came: parallel calls of other kinds can come between a call and its result.
    const groupOfCall = new Map<string, string>();
    const pictures = new Map<string, TranscriptRow[]>();
    const close = () => {
        if (open !== null) {
            rows.push({ kind: 'tools', key: open.key, group: groupOf(open.key, open.kind, open.calls) });
            open = null;
        }
    };
    for (const [index, item] of items.entries()) {
        switch (item.kind) {
            case 'tool': {
                const result = item.toolUseId === null ? null : (results.get(item.toolUseId) ?? null);
                const kind = KINDS[item.name] ?? 'other';
                const call: ToolCall = {
                    id: item.id,
                    name: item.name,
                    shownName: shownNameOf(item.name),
                    kind,
                    input: item.input,
                    args: item.more ? null : argsOf(item.input),
                    inputCut: item.more,
                    result,
                    ended: result === null && index < lastEnd,
                    at: item.at,
                };
                // Other tools run together only by name: "Used search 3 times", never three tools in one.
                const joins = open !== null && open.kind === kind && (kind !== 'other' || open.name === item.name);
                if (!joins) {
                    close();
                    open = { key: item.id, kind, name: item.name, calls: [] };
                }
                open?.calls.push(call);
                if (item.toolUseId !== null && open !== null) {
                    groupOfCall.set(item.toolUseId, open.key);
                }
                break;
            }
            case 'tool-result':
                break; // shown with its call
            case 'image': {
                const row: TranscriptRow = {
                    kind: 'image',
                    key: item.id,
                    who: item.from,
                    image: item.image,
                    width: item.width,
                    height: item.height,
                    tooLarge: item.tooLarge,
                };
                const group =
                    item.from === 'tool' && item.toolUseId !== null ? groupOfCall.get(item.toolUseId) : undefined;
                if (group === undefined) {
                    // The person's picture, or a tool's whose call isn't on these pages: where it is.
                    close();
                    rows.push(row);
                } else {
                    pictures.set(group, [...(pictures.get(group) ?? []), row]);
                }
                break;
            }
            case 'user':
            case 'assistant':
                close();
                rows.push({ kind: 'message', key: item.id, who: item.kind, text: item.text, more: item.more });
                break;
            case 'note':
                close();
                rows.push({ kind: 'note', key: item.id, text: item.text, failed: false });
                break;
            case 'turn-end':
                close();
                if (!item.ok) {
                    rows.push({ kind: 'note', key: item.id, text: TURN_FAILED, failed: true });
                }
                break;
        }
    }
    close();
    return pictures.size === 0
        ? rows
        : rows.flatMap((row) => (row.kind === 'tools' ? [row, ...(pictures.get(row.key) ?? [])] : [row]));
}

function titleOf(kind: ToolKind, calls: readonly ToolCall[]): string {
    const n = calls.length;
    switch (kind) {
        case 'command':
            return plural(n, 'Ran a command', 'Ran # commands');
        case 'edit': {
            const files = new Set(calls.map((call) => pathOf(call) ?? call.id)).size;
            return plural(files, 'Edited a file', 'Edited # files');
        }
        case 'read': {
            const files = new Set(calls.map((call) => pathOf(call) ?? call.id)).size;
            return plural(files, 'Read a file', 'Read # files');
        }
        case 'search':
            return plural(n, 'Searched once', 'Searched # times');
        case 'web':
            return plural(n, 'Looked up a page', 'Looked up # pages');
        case 'agent':
            return plural(n, 'Ran a subagent', 'Ran # subagents');
        case 'plan':
            return 'Updated the plan';
        case 'other': {
            const name = calls[0]?.shownName ?? 'a tool';
            return n === 1 ? `Used ${name}` : `Used ${name} ${n} times`;
        }
    }
}

/** What one call acted on, in a few words. */
export function callSubject(call: ToolCall): string {
    const args = call.args;
    switch (call.kind) {
        case 'command':
            return firstLine(text(args?.command) ?? text(args?.description) ?? call.input);
        case 'edit':
        case 'read': {
            const path = pathOf(call);
            return path === null ? '' : baseName(path);
        }
        case 'search':
            return text(args?.pattern) ?? text(args?.path) ?? '';
        case 'web':
            return text(args?.url) ?? text(args?.query) ?? '';
        case 'agent':
            return text(args?.description) ?? firstLine(text(args?.prompt) ?? '');
        case 'plan':
            return '';
        case 'other':
            return args === null ? firstLine(call.input) : firstLine(compactArgs(args));
    }
}

function compactArgs(args: Readonly<Record<string, unknown>>): string {
    return Object.entries(args)
        .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
        .join(', ');
}

/** "3 s", "2 min": how long, from milliseconds; null under a second. */
export function tookWords(ms: number | null): string | null {
    if (ms === null || ms < 1000) {
        return null;
    }
    const seconds = Math.round(ms / 1000);
    return seconds < 60 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
}

const DETAIL_MAX = 160;

function groupOf(key: string, kind: ToolKind, calls: readonly ToolCall[]): ToolGroup {
    const subjects = [...new Set(calls.map(callSubject).filter((subject) => subject !== ''))];
    const joined = kind === 'command' || kind === 'agent' ? (subjects[0] ?? '') : subjects.join(', ');
    let added: number | null = null;
    let removed: number | null = null;
    if (kind === 'edit') {
        // Only what went through: a failed edit changed nothing, and one still running hasn't yet.
        const counts = calls.filter((call) => call.result !== null && !call.result.error).map(editCounts);
        if (counts.length > 0 && counts.every((each) => each !== null)) {
            added = counts.reduce((sum, each) => sum + (each?.added ?? 0), 0);
            removed = counts.reduce((sum, each) => sum + (each?.removed ?? 0), 0);
        }
    }
    const first = calls[0]?.at ?? null;
    const ends = calls.map((call) => call.result?.at ?? null);
    const last = ends.every((end) => end !== null) && ends.length > 0 ? Math.max(...ends) : null;
    return {
        key,
        kind,
        icon: TOOL_ICONS[kind],
        calls,
        title: titleOf(kind, calls),
        detail: joined.length > DETAIL_MAX ? `${joined.slice(0, DETAIL_MAX - 1)}…` : joined,
        added,
        removed,
        failed: calls.filter((call) => call.result?.error === true).length,
        running: calls.filter((call) => call.result === null && !call.ended).length,
        unfinished: calls.filter((call) => call.ended).length,
        tookMs: first === null || last === null ? null : last - first,
    };
}

/** A tool row's second line: what it acted on, how long it took, and how many failed or still run. */
export function groupLine(group: ToolGroup): string {
    const parts = [
        group.detail,
        tookWords(group.tookMs),
        group.failed > 0 ? `${group.failed} failed` : null,
        group.running > 0 ? (group.calls.length === 1 ? 'running' : `${group.running} running`) : null,
        group.unfinished > 0 ? (group.calls.length === 1 ? 'unfinished' : `${group.unfinished} unfinished`) : null,
    ];
    return parts.filter((part): part is string => part !== null && part !== '').join(' · ');
}

/** "+42 −7", or null. */
export function diffCounts(added: number | null, removed: number | null): string | null {
    return added === null || removed === null ? null : `+${added} −${removed}`;
}

/** A tool row as one thing for screen readers. */
export function groupLabel(group: ToolGroup): string {
    const counts = diffCounts(group.added, group.removed);
    const words = counts === null ? '' : `, ${group.added} lines added, ${group.removed} removed`;
    const line = groupLine(group);
    return `${group.title}${words}${line === '' ? '' : `, ${line}`}`;
}

// ---- Diffs ---------------------------------------------------------------------------------------

export interface DiffLine {
    readonly kind: 'same' | 'add' | 'del';
    readonly text: string;
}

const count = (diff: readonly DiffLine[], kind: DiffLine['kind']) => diff.filter((line) => line.kind === kind).length;
const linesOf = (value: string) => (value === '' ? [] : value.replace(/\n$/, '').split('\n'));

/**
 * The lines an edit that went through added and removed, or null when its input can't say: a
 * replace-all changes every match (how many, the transcript doesn't tell), a Write over a file that
 * existed replaces lines it never names, and a notebook cell replaced or deleted had a source the input
 * leaves out. A Write counts only when its result says it created the file.
 */
export function editCounts(call: Pick<ToolCall, 'name' | 'args' | 'result'>): {
    readonly added: number;
    readonly removed: number;
} | null {
    const args = call.args;
    if (args === null) {
        return null;
    }
    const replacesAll = (entry: unknown) =>
        typeof entry === 'object' && entry !== null && (entry as Record<string, unknown>).replace_all === true;
    switch (call.name) {
        case 'Edit':
            if (replacesAll(args)) {
                return null;
            }
            break;
        case 'MultiEdit':
            if (!Array.isArray(args.edits) || args.edits.some(replacesAll)) {
                return null;
            }
            break;
        case 'Write':
            if (!/^File created successfully/i.test(call.result?.text ?? '')) {
                return null;
            }
            break;
        case 'NotebookEdit':
            if (args.edit_mode !== 'insert') {
                return null;
            }
            break;
        default:
            return null;
    }
    const diff = editDiff(call);
    return diff === null ? null : { added: count(diff, 'add'), removed: count(diff, 'del') };
}

/** Past this many line pairs a diff isn't worked out line by line: the old lines go, the new ones come. */
const DIFF_CELLS = 250_000;

/** A line diff of `before` and `after` (the longest common subsequence), unchanged lines kept. */
export function diffLines(before: string, after: string): readonly DiffLine[] {
    const a = linesOf(before);
    const b = linesOf(after);
    if (a.length * b.length > DIFF_CELLS) {
        return [
            ...a.map((line) => ({ kind: 'del' as const, text: line })),
            ...b.map((line) => ({ kind: 'add' as const, text: line })),
        ];
    }
    // lengths[i][j]: the longest common run of a[i..] and b[j..].
    const lengths: number[][] = Array.from({ length: a.length + 1 }, () =>
        Array.from({ length: b.length + 1 }, () => 0),
    );
    for (let i = a.length - 1; i >= 0; i -= 1) {
        for (let j = b.length - 1; j >= 0; j -= 1) {
            lengths[i]![j] =
                a[i] === b[j] ? lengths[i + 1]![j + 1]! + 1 : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
        }
    }
    const out: DiffLine[] = [];
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) {
            out.push({ kind: 'same', text: a[i]! });
            i += 1;
            j += 1;
        } else if (lengths[i + 1]![j]! >= lengths[i]![j + 1]!) {
            out.push({ kind: 'del', text: a[i]! });
            i += 1;
        } else {
            out.push({ kind: 'add', text: b[j]! });
            j += 1;
        }
    }
    for (; i < a.length; i += 1) {
        out.push({ kind: 'del', text: a[i]! });
    }
    for (; j < b.length; j += 1) {
        out.push({ kind: 'add', text: b[j]! });
    }
    return out;
}

/** An edit call's diff from its own input, or null when the input can't be read (cut, or another shape). */
export function editDiff(call: Pick<ToolCall, 'name' | 'args'>): readonly DiffLine[] | null {
    const args = call.args;
    if (args === null) {
        return null;
    }
    const str = (value: unknown) => (typeof value === 'string' ? value : null);
    switch (call.name) {
        case 'Edit': {
            const before = str(args.old_string);
            const after = str(args.new_string);
            return before === null || after === null ? null : diffLines(before, after);
        }
        case 'MultiEdit': {
            if (!Array.isArray(args.edits)) {
                return null;
            }
            const parts = args.edits.map((edit: unknown) => {
                const entry = typeof edit === 'object' && edit !== null ? (edit as Record<string, unknown>) : {};
                const before = str(entry.old_string);
                const after = str(entry.new_string);
                return before === null || after === null ? null : diffLines(before, after);
            });
            return parts.every((part) => part !== null) ? parts.flat() : null;
        }
        case 'Write': {
            const content = str(args.content);
            return content === null ? null : linesOf(content).map((line) => ({ kind: 'add' as const, text: line }));
        }
        case 'NotebookEdit': {
            const source = str(args.new_source);
            return source === null ? null : linesOf(source).map((line) => ({ kind: 'add' as const, text: line }));
        }
        default:
            return null;
    }
}

// ---- Details (S5) --------------------------------------------------------------------------------

/** A block of text a sheet shows cut to its first lines, with the whole of it to show or copy. */
export interface TextBlock {
    readonly text: string;
    /** The first `SHOWN_LINES` lines. */
    readonly shown: string;
    /** Lines past those shown. */
    readonly hiddenLines: number;
    readonly error: boolean;
}

/** How many lines of an input or output show before "Show all". */
export const SHOWN_LINES = 30;
/** How many lines of a diff show before "Show all". */
export const SHOWN_DIFF_LINES = 60;

export function textBlock(value: string, error = false, lines = SHOWN_LINES): TextBlock {
    const all = value.replace(/\n+$/, '').split('\n');
    const shown = all.slice(0, lines).join('\n');
    return { text: value, shown, hiddenLines: Math.max(0, all.length - lines), error };
}

export interface DetailSection {
    readonly key: string;
    /** The command, the file, the pattern or the tool. */
    readonly heading: string;
    /** The heading is a file's path: one line, cut in its middle. */
    readonly path: boolean;
    /** "+3 −1" on an edit, or null. */
    readonly badge: string | null;
    readonly failed: boolean;
    readonly input: TextBlock | null;
    readonly diff: readonly DiffLine[] | null;
    readonly output: TextBlock | null;
    /** What's missing or cut, in words. */
    readonly notes: readonly string[];
}

export interface ToolDetails {
    readonly title: string;
    readonly subtitle: string;
    readonly sections: readonly DetailSection[];
}

export const INPUT_CUT = 'The factory sent only the first 4,000 characters of this call.';
export const OUTPUT_CUT = 'The factory sent only the first 16,000 characters of its output.';
export const NO_OUTPUT_YET = 'No output yet.';
export const NO_RESULT = 'The turn ended before this call sent a result.';
export const NO_OUTPUT = 'No output.';
export const DIFF_UNREADABLE = 'The change is shown as the call was sent: its diff could not be worked out.';

function pretty(call: ToolCall): string {
    return call.args === null ? call.input : JSON.stringify(call.args, null, 2);
}

function sectionOf(call: ToolCall): DetailSection {
    const notes: string[] = [];
    if (call.inputCut) {
        notes.push(INPUT_CUT);
    }
    if (call.result?.more === true) {
        notes.push(OUTPUT_CUT);
    }
    const result = call.result;
    const output = result === null ? null : result.text.trim() === '' ? null : textBlock(result.text, result.error);
    if (result === null) {
        notes.push(call.ended ? NO_RESULT : NO_OUTPUT_YET);
    } else if (output === null) {
        notes.push(NO_OUTPUT);
    }
    const base = { key: call.id, failed: result?.error === true, output, notes, path: false };
    switch (call.kind) {
        case 'command': {
            const command = text(call.args?.command) ?? call.input;
            const description = text(call.args?.description);
            return {
                ...base,
                heading: description ?? firstLine(command),
                badge: null,
                input: textBlock(`$ ${command}`),
                diff: null,
            };
        }
        case 'edit': {
            const diff = editDiff(call);
            const counts = result === null || result.error ? null : editCounts(call);
            if (diff === null) {
                notes.unshift(DIFF_UNREADABLE);
            }
            // A successful edit's output is the file's new lines again: the diff says it better.
            return {
                ...base,
                heading: pathOf(call) ?? call.shownName,
                path: pathOf(call) !== null,
                // The diff shows what was sent; the counts only what went through and can be known.
                badge: counts === null ? null : diffCounts(counts.added, counts.removed),
                input: diff === null ? textBlock(pretty(call)) : null,
                diff,
                output: result?.error === true ? output : null,
                notes: result !== null && result.error !== true ? notes.filter((note) => note !== NO_OUTPUT) : notes,
            };
        }
        case 'read':
            return {
                ...base,
                heading: pathOf(call) ?? call.shownName,
                path: pathOf(call) !== null,
                badge: null,
                // An input the broker cut has no file to name: show what came.
                input: call.args === null ? textBlock(pretty(call)) : null,
                diff: null,
            };
        case 'search': {
            const pattern = text(call.args?.pattern);
            const where = text(call.args?.path);
            const heading = [pattern, where === null ? null : `in ${where}`].filter(Boolean).join(' ');
            return {
                ...base,
                heading: heading === '' ? call.shownName : heading,
                badge: null,
                input: call.args === null ? textBlock(pretty(call)) : null,
                diff: null,
            };
        }
        default:
            return {
                ...base,
                heading: callSubject(call) === '' ? call.shownName : `${call.shownName}: ${callSubject(call)}`,
                badge: null,
                input: textBlock(pretty(call)),
                diff: null,
            };
    }
}

/** The sheet for a tool row: its title, "+42 −7 · 1 failed · 3 min ago", and one section per call. */
export function toolDetails(group: ToolGroup, now: number): ToolDetails {
    const at = group.calls[0]?.at ?? null;
    const subtitle = [
        diffCounts(group.added, group.removed),
        tookWords(group.tookMs),
        group.failed > 0 ? `${group.failed} failed` : null,
        group.running > 0 ? `${group.running} running` : null,
        group.unfinished > 0 ? `${group.unfinished} unfinished` : null,
        at === null ? null : ago(at, now),
    ]
        .filter((part): part is string => part !== null)
        .join(' · ');
    const sections = group.calls.map(sectionOf);
    // The broker gives no session folder: paths read from the folder all of this sheet's files share.
    const short = shortPaths(sections.filter((section) => section.path).map((section) => section.heading));
    return {
        title: group.title,
        subtitle,
        sections: sections.map((section) =>
            section.path ? { ...section, heading: short.get(section.heading) ?? section.heading } : section,
        ),
    };
}

/**
 * Paths without the folder they all share (`/home/ada/web/app.ts` and `/home/ada/web/assets/a.png` read
 * `app.ts` and `assets/a.png`); a single path reads as its file's name. By whole folders, never inside one.
 */
export function shortPaths(paths: readonly string[]): ReadonlyMap<string, string> {
    const unique = [...new Set(paths)];
    if (unique.length === 0) {
        return new Map();
    }
    const folders = unique.map((path) => path.split('/').slice(0, -1));
    let shared = folders[0]!.length;
    for (const folder of folders) {
        let same = 0;
        while (same < shared && same < folder.length && folder[same] === folders[0]![same]) {
            same += 1;
        }
        shared = same;
    }
    return new Map(
        unique.map((path) => {
            const rest = path.split('/').slice(shared).join('/');
            return [path, rest === '' ? path : rest];
        }),
    );
}

export const SHARED_FAILED = 'Failed.';
export const SHARED_OUTPUT = 'Output';

/**
 * What Share sends: per call, all the sheet says of it as text (its file or command, whether it
 * failed, its command line, diff or input, its whole output, and what is cut or missing), so a shared
 * failed edit doesn't read as a change that happened.
 */
export function detailsText(details: ToolDetails): string {
    return details.sections
        .map((section) => {
            const parts = [
                section.badge === null ? section.heading : `${section.heading} ${section.badge}`,
                section.failed ? SHARED_FAILED : null,
                section.diff !== null ? diffText(section.diff) : (section.input?.text ?? null),
                section.output === null ? null : `${SHARED_OUTPUT}\n${section.output.text.replace(/\n+$/, '')}`,
                ...section.notes,
            ];
            return parts.filter((part): part is string => part !== null && part !== '').join('\n');
        })
        .join('\n\n');
}

// ---- The working line (S2) -------------------------------------------------------------------------

/** "Working · 12 s": while the broker says the session works, for how long (the broker names no step). */
export function workingLine(since: number | null, now: number): string {
    if (since === null) {
        return 'Working';
    }
    const seconds = Math.max(0, Math.floor((now - since) / 1000));
    const took =
        seconds < 60
            ? `${seconds} s`
            : seconds < 3600
              ? `${Math.floor(seconds / 60)} min`
              : `${Math.floor(seconds / 3600)} h`;
    return `Working · ${took}`;
}

/** The tool row with this key among the rows, or null (the transcript was read again since). */
export function findGroup(rows: readonly TranscriptRow[], key: string): ToolGroup | null {
    for (const row of rows) {
        if (row.kind === 'tools' && row.key === key) {
            return row.group;
        }
    }
    return null;
}

/** A diff as text to copy: each line with its mark. */
export function diffText(diff: readonly DiffLine[]): string {
    return diff.map((line) => `${line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '} ${line.text}`).join('\n');
}
