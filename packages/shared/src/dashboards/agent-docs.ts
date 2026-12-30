/**
 * Where agents read the data and dashboard format: the socios' data tools
 * (`src/server/dashboards`) and connected agents' (`src/server/agents`)
 * name the same articles. On a small context window, or with the
 * `agent-docs-compact` flag on for the person, they name the short
 * reference, which arrives whole in one `read_docs` result, and
 * `read_docs /docs/data-for-agents` answers with it too. Either way, one
 * section of the long article is one read: `/docs/data-for-agents/<section>`.
 */
import { compactMarkdownTables } from '../text/markdown-tables.js';

/** The long reference: `content/docs/user/data-for-agents.md`. */
export const DATA_DOCS_PATH = '/docs/data-for-agents';
/** The short dashboard reference of #389: `content/docs/user/dashboards-for-agents.md`. */
export const DASHBOARD_DOCS_PATH = '/docs/dashboards-for-agents';
/** The short data reference: `content/docs/user/data-for-agents-short.md`. */
export const DATA_SHORT_DOCS_PATH = '/docs/data-for-agents-short';

/**
 * The largest context window, in tokens, that reads the short reference
 * without the flag. At 32,768 a tool result is cut near 2,300 tokens, at
 * 65,536 near 4,600: the long article (49k characters) reaches either only
 * in excerpts.
 */
export const SMALL_CONTEXT_WINDOW = 65_536;

/**
 * Whether an agent reads the short reference: with `agent-docs-compact`
 * on, whatever the window (a small model may declare a big one), or on a
 * window of at most `SMALL_CONTEXT_WINDOW` tokens. An unknown window
 * (a connected agent's) follows the flag alone.
 */
export const compactAgentDocs = (flagOn: boolean, contextWindow?: number) =>
    flagOn || (contextWindow !== undefined && contextWindow <= SMALL_CONTEXT_WINDOW);

/**
 * Said by the tools that save a dashboard, to socios and connected agents
 * alike: enough on its own for an agent that may not read the help.
 */
export const DATE_RANGE_HELP =
    'Over dated data, start a new dashboard with a date range: a parameter { "name": "range", "label": "Date range", "kind": "window", "default": "trailing_12_months", "remember": "url" }, without choices, and "window": { "$param": "range" } on each block that follows it; a block with a comparison (windows) keeps its own dates. When you give an existing dashboard one, tell the person before you save which blocks follow, which keep their dates and which figures change.';

/** What a dashboard's own text tells people who can't read its data. */
export const MENUS_HELP =
    'People who see this dashboard may also see the choices in its menus, even if they can’t read all of its data.';

/** Said once with any list of problems: where the format is written down. */
export const FORMAT_HELP = `Read the format reference with read_docs ${DATA_DOCS_PATH} (the query spec, the dashboard definition and a worked example), then fix each problem at its path.`;

/** `FORMAT_HELP` for an agent that reads the short reference. */
export const FORMAT_HELP_COMPACT = `Read the short format reference with read_docs ${DATA_SHORT_DOCS_PATH} (examples first, then the query spec, the definition and the codes), then fix each problem at its path.`;

/** An answer with `FORMAT_HELP`, given the short reference's help instead; any other answer as it is. */
export function withCompactHelp<T>(answer: T): T {
    return answer && typeof answer === 'object' && (answer as { help?: unknown }).help === FORMAT_HELP
        ? { ...answer, help: FORMAT_HELP_COMPACT }
        : answer;
}

// ── Sections of the long reference ───────────────────────────────────────

const EXAMPLES = 'Worked examples';
/**
 * The long article's sections by name, each the headings it is made of:
 * a heading's own text, up to the next heading of any level. Every heading
 * of the article is in one (a test checks it), and each fits one tool
 * result on a 32,768-token window. The short reference lists the names.
 */
export const DATA_DOCS_SECTIONS = {
    access: ['Scopes', "What an agent can and can't do", 'Reading an answer'],
    tools: ['The tools', 'Reading data', "Datasets you can't see", 'Reading dashboards', 'Making dashboards'],
    'query-spec': ['The query spec'],
    fields: ['Fields and operators'],
    definition: ['The dashboard definition, schema 1', 'Limits', 'Sources', 'Saving'],
    blocks: ['Blocks'],
    parameters: ['Parameters', 'Checks'],
    'date-range': ['A date range'],
    patches: ['Patches'],
    versions: ['Versions and conflicts'],
    views: ['Views'],
    codes: ['Codes'],
    'examples/look-at-data': [EXAMPLES, 'Look at the data'],
    'examples/dashboard': [EXAMPLES, 'Make a dashboard'],
    'examples/monthly-chart': [EXAMPLES, 'Make a monthly chart, a month against last month and a top list'],
    'examples/array-count': [EXAMPLES, 'Count rows per element of an array'],
    // With its rules, so the recipe is enough on its own.
    'examples/date-range': ['A date range', EXAMPLES, 'Give a dashboard a date range'],
    'examples/patch': [EXAMPLES, 'Change it with a patch'],
    'examples/view': [EXAMPLES, 'Make a personal view'],
} as const satisfies Record<string, readonly string[]>;
export type DataDocsSection = keyof typeof DATA_DOCS_SECTIONS;
export const DATA_DOCS_SECTION_NAMES = Object.keys(DATA_DOCS_SECTIONS) as DataDocsSection[];

/** Each heading of a Markdown text (outside code fences), with its line and the text under it. */
export function markdownHeadings(markdown: string) {
    const lines = markdown.split('\n');
    const found: Array<{ title: string; start: number; end: number }> = [];
    let fence: string | undefined;
    lines.forEach((line, index) => {
        const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
        if (marker && (!fence || (marker[0] === fence[0] && marker.length >= fence.length))) {
            fence = fence ? undefined : marker;
            return;
        }
        const heading = fence ? null : /^#{1,6} +(.+?) *#* *$/.exec(line);
        if (heading) {
            const last = found.at(-1);
            if (last) {
                last.end = index;
            }
            found.push({ title: heading[1]!, start: index, end: lines.length });
        }
    });
    return found.map(({ title, start, end }) => ({ title, text: lines.slice(start, end).join('\n').trim() }));
}

/** One named section of the long article's Markdown, or null for an unknown name. */
export function dataDocsSection(markdown: string, name: string): string | null {
    if (!Object.hasOwn(DATA_DOCS_SECTIONS, name)) {
        return null;
    }
    const headings = markdownHeadings(markdown);
    return DATA_DOCS_SECTIONS[name as DataDocsSection]
        .map((title) => headings.find((heading) => heading.title === title)?.text ?? '')
        .filter(Boolean)
        .join('\n\n');
}

/** What `read_docs` answers for an agent: an article, a section of the long reference, or not found. */
export type AgentDocsRead =
    | { outcome: 'found'; path: string; section?: string; note?: string; markdown: string }
    | { outcome: 'not_found'; message: string; sections?: readonly string[] };

const NOT_FOUND = { outcome: 'not_found', message: 'Documentation article not found.' } as const;
const SHORT_NOTE = `The short reference of ${DATA_DOCS_PATH}, which arrives whole on a small context window. For any detail, read one section with read_docs ${DATA_DOCS_PATH}/<section>; the names are at its end.`;

/**
 * `read_docs` for socios and connected agents alike. `markdownOf` reads an
 * article the person may read (null otherwise). `compact` (see
 * `compactAgentDocs`): tables come without their padding, and the long
 * reference answers with its short one. A section of the long reference
 * (`/docs/data-for-agents/<section>`) always comes whole and compact; an
 * unknown name answers not found with the names there are.
 */
export function readAgentDocs(
    path: string,
    markdownOf: (path: string) => string | null,
    compact: boolean,
): AgentDocsRead {
    if (path.startsWith(`${DATA_DOCS_PATH}/`)) {
        const article = markdownOf(DATA_DOCS_PATH);
        if (article === null) {
            return NOT_FOUND;
        }
        const name = path.slice(DATA_DOCS_PATH.length + 1);
        const section = dataDocsSection(article, name);
        return section === null
            ? {
                  outcome: 'not_found',
                  message: `${DATA_DOCS_PATH} has no section "${name}". Read one of: ${DATA_DOCS_SECTION_NAMES.join(', ')} (as ${DATA_DOCS_PATH}/<section>).`,
                  sections: DATA_DOCS_SECTION_NAMES,
              }
            : { outcome: 'found', path, section: name, markdown: compactMarkdownTables(section) };
    }
    if (compact && path === DATA_DOCS_PATH) {
        const short = markdownOf(DATA_SHORT_DOCS_PATH);
        if (short !== null) {
            return {
                outcome: 'found',
                path: DATA_SHORT_DOCS_PATH,
                note: SHORT_NOTE,
                markdown: compactMarkdownTables(short),
            };
        }
    }
    const markdown = markdownOf(path);
    return markdown === null
        ? NOT_FOUND
        : { outcome: 'found', path, markdown: compact ? compactMarkdownTables(markdown) : markdown };
}
