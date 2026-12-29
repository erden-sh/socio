/*
 * The friendly names of the socios' tools (CB-72), shared by the web and
 * the app. A label names its icon; each client maps the names to
 * its own icon set (the web's lucide-react, the app's), so nothing here
 * imports one. Its words are keys of the `chat.tools` namespace with
 * their values (the names and titles a step acted on), which each client
 * says in its reader's language (`sayToolLine`), so nothing here holds
 * English either.
 */

/** The icons a step may show, by lucide name. */
export const TOOL_ICONS = [
    'app-window',
    'book-open',
    'calendar-clock',
    'chart-column',
    'circle-dot',
    'copy',
    'database',
    'file-check',
    'file-code',
    'file-pen',
    'file-plus',
    'file-text',
    'file-up',
    'files',
    'folder-input',
    'folder-open',
    'folder-plus',
    'globe',
    'key-round',
    'keyboard',
    'library',
    'lightbulb',
    'list-checks',
    'message-square',
    'monitor',
    'mouse-pointer-click',
    'paperclip',
    'play',
    'scroll-text',
    'search',
    'square-pen',
    'table',
    'target',
    'terminal',
    'thumbs-up',
    'wrench',
] as const;
export type ToolIcon = (typeof TOOL_ICONS)[number];

/** A tool call's arguments, parsed (empty while they stream). */
export type Args = Record<string, unknown>;

/** The namespace of the steps' words. */
export const TOOL_LABELS_NS = 'chat.tools';

/** A step's words: a `chat.tools` key (with its namespace) and its values, said by the client. */
export interface ToolWords {
    /** `chat.tools:<key>`. */
    readonly key: string;
    /** Its variables (names, titles, a count), a nested line said first. */
    readonly values?: Readonly<Record<string, string | number | ToolWords>>;
}

/** What a step shows: its words, or data as it is (a path, a host, a command, an issue's id). */
export type ToolLine = string | ToolWords;

/** A `t` as i18next's: a key with its namespace, and its values. */
export type ToolTranslate = (key: string, values?: Record<string, unknown>) => string;

/** `line` in words through `t`, nested lines first; data as it is. */
export function sayToolLine(t: ToolTranslate, line: ToolLine): string {
    if (typeof line === 'string') {
        return line;
    }
    if (line.values === undefined) {
        return t(line.key);
    }
    const values: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(line.values)) {
        values[name] = typeof value === 'object' ? sayToolLine(t, value) : value;
    }
    return t(line.key, values);
}

/** A tool's own words: `key` under its name's (`search_web` → `chat.tools:search-web.<key>`). */
type Own = (key: string, values?: ToolWords['values']) => ToolWords;

interface ToolLabel {
    icon: ToolIcon;
    /**
     * Which of its verb pairs a call reads: a key under the tool's own
     * (`withdraw` → `vote-improvement.withdraw.running`), or none for its
     * own `running` and `done`.
     */
    variant?: (args: Args) => string | undefined;
    /**
     * What it acted on, finishing the sentence: "for “export”" after
     * "Searched the board". From the arguments, or the result's title.
     */
    detail?: (args: Args, result: Args, own: Own) => ToolLine | undefined;
    /** The detail is code (a command): it shows in monospace. */
    code?: boolean;
}

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
const clip = (value: string, max = 60) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
/** `make` of the value, clipped, when there is one. */
const given = (value: unknown, make: (found: string) => ToolLine) => {
    const found = text(value);
    return found ? make(clip(found)) : undefined;
};
/** A name or title in the reader's quotation marks: “export”. */
const quote = (value: unknown) =>
    given(value, (found) => ({ key: `${TOOL_LABELS_NS}:quoted`, values: { text: found } }));
const host = (value: unknown) => {
    const found = text(value);
    if (!found) {
        return undefined;
    }
    try {
        return new URL(found).host || clip(found);
    } catch {
        return clip(found);
    }
};
const titleOf = (args: Args, result: Args) => quote(result.title) ?? quote(args.title);
const fields = (value: unknown): Args => (value && typeof value === 'object' ? (value as Args) : {});
/** A dashboard definition's title, from a tool's `definition`. */
const definitionTitle = (args: Args) => quote(fields(args.definition).title);
/** A metric definition's label, from a tool's `definition`. */
const metricLabel = (args: Args) => quote(fields(args.definition).label);
/** A view definition's name, from a tool's `definition`. */
const definitionName = (args: Args) => quote(fields(args.definition).name);
/** The title of the dashboard a result names (`{ dashboard: { title } }`). */
const dashboardTitle = (result: Args) => quote(fields(result.dashboard).title);

/** The tool's `detail` line with the value as `name`, when there is one. */
const into = (own: Own, name: string, value: unknown) => given(value, (found) => own('detail', { [name]: found }));

/**
 * An icon, verbs and what each acted on per tool, so a step reads
 * "Searched the board for “export”". Each tool's words are under its name
 * in `chat.tools` (`running`, `done`, `detail`, and `none` for what it
 * acted on when the call doesn't say). A tool not listed reads
 * "Used <its name in words>".
 */
const labels: Record<string, ToolLabel> = {
    search_improvements: {
        icon: 'search',
        detail: (args, _result, own) => into(own, 'query', args.query),
    },
    read_improvement: {
        icon: 'circle-dot',
        detail: (args, _result, own) => text(args.issue) ?? own('none'),
    },
    file_improvement: {
        icon: 'square-pen',
        detail: (args) => quote(args.title),
    },
    vote_improvement: {
        icon: 'thumbs-up',
        variant: (args) => (args.withdraw === true ? 'withdraw' : undefined),
        detail: (args) => text(args.issue),
    },
    comment_on_improvement: {
        icon: 'message-square',
        detail: (args) => text(args.issue),
    },
    set_improvement_status: {
        icon: 'circle-dot',
        detail: (args) => text(args.issue),
    },
    list_authorized_spaces: { icon: 'library' },
    create_space: {
        icon: 'folder-plus',
        detail: (args) => quote(args.name),
    },
    rename_space: {
        icon: 'square-pen',
        detail: (args, _result, own) => into(own, 'name', args.name),
    },
    list_space_pages: { icon: 'files' },
    search_space_pages: {
        icon: 'search',
        detail: (args, _result, own) => into(own, 'query', args.query),
    },
    read_space_page: {
        icon: 'file-text',
        detail: (args, result, own) => titleOf(args, result) ?? own('none'),
    },
    create_space_page: {
        icon: 'file-plus',
        detail: (args, result, own) => titleOf(args, result) ?? own('none'),
    },
    edit_space_page: {
        icon: 'file-pen',
        detail: (args, result, own) => titleOf(args, result) ?? own('none'),
    },
    move_space_page: {
        icon: 'folder-input',
        detail: (args, result, own) => titleOf(args, result) ?? own('none'),
    },
    review_space_page: { icon: 'file-check' },
    insert_dataset_view: {
        icon: 'chart-column',
        detail: (args) => quote(args.title),
    },
    data_list: { icon: 'database' },
    data_describe: {
        icon: 'database',
        detail: (args, _result, own) => text(args.dataset) ?? own('none'),
    },
    data_create_table: {
        icon: 'table',
        detail: (args) => text(args.table),
    },
    data_add_column: {
        icon: 'table',
        detail: (args, _result, own) => into(own, 'table', args.table),
    },
    data_create_index: {
        icon: 'table',
        detail: (args, _result, own) => into(own, 'table', args.table),
    },
    data_drop_index: {
        icon: 'table',
        detail: (args, _result, own) => into(own, 'table', args.table),
    },
    data_analyze: {
        icon: 'table',
        detail: (args, _result, own) => into(own, 'table', args.table),
    },
    data_insert: {
        icon: 'table',
        detail: (args, _result, own) => into(own, 'table', args.table),
    },
    data_upsert: {
        icon: 'table',
        detail: (args, _result, own) => into(own, 'table', args.table),
    },
    data_query: {
        icon: 'database',
        detail: (args, _result, own) => text(args.dataset) ?? own('none'),
    },
    data_create_dataset: {
        icon: 'database',
        detail: (args) => quote(args.name),
    },
    data_request_access: {
        icon: 'key-round',
        detail: (args, _result, own) => into(own, 'target', args.dataset ?? args.folder),
    },
    // Data sources, dashboards and views (CB-452).
    list_data_sources: { icon: 'database' },
    describe_source: {
        icon: 'database',
        detail: (args, _result, own) => text(args.source) ?? own('none'),
    },
    preview_query: {
        icon: 'database',
        detail: (args, _result, own) => into(own, 'table', fields(fields(args.spec).source).table),
    },
    list_dashboards: { icon: 'chart-column' },
    read_dashboard: {
        icon: 'chart-column',
        detail: (_args, result, own) => dashboardTitle(result) ?? own('none'),
    },
    validate_dashboard: {
        icon: 'file-check',
        detail: (args) => definitionTitle(args),
    },
    preview_dashboard: {
        icon: 'chart-column',
        detail: (args) => definitionTitle(args),
    },
    create_dashboard: {
        icon: 'chart-column',
        detail: (args, result) => dashboardTitle(result) ?? definitionTitle(args),
    },
    update_dashboard: {
        icon: 'chart-column',
        detail: (args, result) => dashboardTitle(result) ?? definitionTitle(args),
    },
    list_metrics: {
        icon: 'chart-column',
        detail: (args, _result, own) => into(own, 'words', args.words),
    },
    read_metric: {
        icon: 'chart-column',
        detail: (args, _result, own) => text(args.metric) ?? own('none'),
    },
    query_metric: {
        icon: 'chart-column',
        detail: (args, _result, own) => text(args.metric) ?? own('none'),
    },
    try_metric: {
        icon: 'chart-column',
        detail: (args) => metricLabel(args),
    },
    define_metric: {
        icon: 'chart-column',
        detail: (args) => metricLabel(args),
    },
    propose_unit: {
        icon: 'chart-column',
        detail: (args) => quote(args.column),
    },
    list_views: {
        icon: 'table',
        detail: (args, _result, own) => into(own, 'table', args.table),
    },
    create_view: {
        icon: 'table',
        detail: (args, _result, own) => definitionName(args) ?? into(own, 'table', args.table),
    },
    update_view: {
        icon: 'table',
        detail: (args, _result, own) => definitionName(args) ?? into(own, 'table', args.table),
    },
    files_put: {
        icon: 'file-up',
        detail: (args, _result, own) => text(args.path) ?? own('none'),
    },
    files_get: {
        icon: 'file-text',
        detail: (args, _result, own) => text(args.path) ?? own('none'),
    },
    space_media_upload: {
        icon: 'file-up',
        detail: (args, result, own) => {
            const { uploaded, reused, failed, status } = result;
            // Counted once it ended: files that wait on their approval card aren't missing.
            if (
                typeof uploaded === 'number' &&
                typeof reused === 'number' &&
                typeof failed === 'number' &&
                failed > 0 &&
                status !== 'pending_approval' &&
                status !== 'waiting_for_approval'
            ) {
                const stored = uploaded + reused;
                return own('some', { stored, count: stored + failed });
            }
            return Array.isArray(args.files) ? own('files', { count: args.files.length }) : own('none');
        },
    },
    files_copy: {
        icon: 'copy',
        detail: (args, _result, own) => text(args.from) ?? own('none'),
    },
    files_list: {
        icon: 'folder-open',
        detail: (args, _result, own) => into(own, 'folder', args.prefix),
    },
    attachments_list: { icon: 'paperclip' },
    search_web: {
        icon: 'globe',
        detail: (args, _result, own) =>
            into(own, 'query', Array.isArray(args.search_queries) ? args.search_queries[0] : args.objective),
    },
    read_public_page: {
        icon: 'globe',
        detail: (args, _result, own) => host(args.url) ?? own('none'),
    },
    http_get: {
        icon: 'globe',
        detail: (args, _result, own) => host(args.url) ?? own('none'),
    },
    http_json: {
        icon: 'globe',
        detail: (args, _result, own) => host(args.url) ?? own('none'),
    },
    request_capability: { icon: 'lightbulb' },
    job_save: {
        icon: 'file-code',
        detail: (args) => quote(args.name),
    },
    job_run: { icon: 'play' },
    job_list: { icon: 'list-checks' },
    job_logs: { icon: 'scroll-text' },
    job_status: { icon: 'list-checks' },
    job_inspect: { icon: 'list-checks' },
    job_retry: { icon: 'play' },
    schedule_create: {
        icon: 'calendar-clock',
        detail: (args, _result, own) => quote(args.title) ?? own('none'),
    },
    schedule_list: { icon: 'calendar-clock' },
    goal_set: {
        icon: 'target',
        detail: (args) => quote(args.title),
    },
    goal_list: { icon: 'target' },
    goal_comment: { icon: 'target' },
    goal_update: { icon: 'target' },
    app_register: {
        icon: 'app-window',
        detail: (args) => quote(args.name),
    },
    app_list: { icon: 'app-window' },
    app_logs: {
        icon: 'app-window',
        detail: (args) => quote(args.app),
    },
    app_unregister: {
        icon: 'app-window',
        detail: (args) => quote(args.app),
    },
    app_package: {
        icon: 'app-window',
        detail: (args) => quote(args.app),
    },
    app_promote: { icon: 'app-window' },
    app_update: { icon: 'app-window' },
    app_combine: { icon: 'app-window' },
    copilotkit_load_skill: {
        icon: 'book-open',
        detail: (args) => quote(args.skill_name),
    },
    copilotkit_read_skill_file: {
        icon: 'book-open',
        detail: (args, _result, own) => text(args.path) ?? own('none'),
    },
    // The socio's computer (CB-72: the inline computer card's labels).
    computer_navigate: {
        icon: 'globe',
        detail: (args, _result, own) => host(args.url) ?? own('none'),
    },
    computer_snapshot: { icon: 'monitor' },
    computer_read: { icon: 'monitor' },
    computer_screenshot: { icon: 'monitor' },
    computer_click: { icon: 'mouse-pointer-click' },
    computer_type: { icon: 'keyboard' },
    computer_key: {
        icon: 'keyboard',
        detail: (args, _result, own) => text(args.key) ?? own('none'),
    },
    computer_scroll: { icon: 'monitor' },
    computer_files_write: {
        icon: 'file-up',
        detail: (args, _result, own) => text(args.path) ?? own('none'),
    },
    computer_files_read: {
        icon: 'file-text',
        detail: (args, _result, own) => text(args.path) ?? own('none'),
    },
    computer_files_list: {
        icon: 'folder-open',
        detail: (args, _result, own) => into(own, 'folder', args.path),
    },
    computer_exec: {
        icon: 'terminal',
        // A command of several lines is a script.
        variant: (args) => (text(args.command)?.includes('\n') ? 'script' : 'command'),
        detail: (args) => text(args.command)?.split('\n')[0],
        code: true,
    },
};

/** The tools with labels of their own, by name. */
export const LABELED_TOOLS: readonly string[] = Object.keys(labels);

/** A step's label as it shows. */
export interface ToolLabelText {
    icon: ToolIcon;
    /** "Searched the board", in `chat.tools` words. */
    verb: ToolWords;
    /** What it acted on, muted after the verb: words, or data as it is. */
    detail?: ToolLine;
    code?: boolean;
}

/** "data_create_table" in words: "data create table". */
const words = (name: string) =>
    name
        .replace(/[_-]+/g, ' ')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .trim();

/** A tool's key in `chat.tools`: its name with hyphens (`search_web` → `search-web`). */
const keyOf = (name: string) => name.replace(/_/g, '-');

/**
 * A step's icon (by name) and sentence, split as it shows: the verb, then
 * what it acted on (muted). `done` picks the past tense. A tool without a
 * label of its own (one added later, or an old run's) reads "Used <its
 * name in words>".
 */
export function toolLabel(name: string, args: Args, result: Args, done: boolean): ToolLabelText {
    const tense = done ? 'done' : 'running';
    const label = labels[name];
    if (!label) {
        const named = words(name);
        return {
            icon: 'wrench',
            verb: named
                ? { key: `${TOOL_LABELS_NS}:unknown.${tense}`, values: { name: named } }
                : { key: `${TOOL_LABELS_NS}:unnamed.${tense}` },
        };
    }
    const base = `${TOOL_LABELS_NS}:${keyOf(name)}`;
    const own: Own = (key, values) =>
        values === undefined ? { key: `${base}.${key}` } : { key: `${base}.${key}`, values };
    const variant = label.variant?.(args);
    const detail = label.detail?.(args, result, own);
    return {
        icon: label.icon,
        verb: { key: variant === undefined ? `${base}.${tense}` : `${base}.${variant}.${tense}` },
        ...(detail === undefined ? {} : { detail }),
        ...(label.code ? { code: true } : {}),
    };
}
