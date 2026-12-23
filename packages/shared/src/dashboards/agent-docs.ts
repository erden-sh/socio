/**
 * Where agents read the data and dashboard format: the socios' data tools
 * (`src/server/dashboards`) and connected agents' (`src/server/agents`)
 * name the same articles. With the `agent-docs-compact` flag on for the
 * person, they name the short reference, which arrives whole in one
 * `read_docs` result on a small model's context window; the long one stays
 * for what the short one leaves out (views, parameters, checks, patches).
 */

/** The long reference: `content/docs/user/data-for-agents.md`. */
export const DATA_DOCS_PATH = '/docs/data-for-agents';
/** The short reference: `content/docs/user/dashboards-for-agents.md`. */
export const DASHBOARD_DOCS_PATH = '/docs/dashboards-for-agents';

/** Said once with any list of problems: where the format is written down. */
export const FORMAT_HELP = `Read the format reference with read_docs ${DATA_DOCS_PATH} (the query spec, the dashboard definition and a worked example), then fix each problem at its path.`;

/** `FORMAT_HELP` with `agent-docs-compact` on. */
export const FORMAT_HELP_COMPACT = `Read the short format reference with read_docs ${DASHBOARD_DOCS_PATH} (an example, the definition, the query spec and the common errors), then fix each problem at its path.`;

/** An answer with `FORMAT_HELP`, given the short reference's help instead; any other answer as it is. */
export function withCompactHelp<T>(answer: T): T {
    return answer && typeof answer === 'object' && (answer as { help?: unknown }).help === FORMAT_HELP
        ? { ...answer, help: FORMAT_HELP_COMPACT }
        : answer;
}
