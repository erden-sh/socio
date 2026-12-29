import type { DatabaseSync } from 'node:sqlite';

import type { ToolCallExtrasStore } from '../turns/tool-call-extras.js';

/** The most one run keeps of its calls' extras, serialized; later ones are not kept. */
const RUN_MAX_BYTES = 1024 * 1024;

/** Connections known to have `agent_runs.toolCallExtras` (a test's may not). */
const ready = new WeakSet<DatabaseSync>();
function hasColumn(db: DatabaseSync) {
    if (ready.has(db)) {
        return true;
    }
    if (
        db
            .prepare('PRAGMA table_info(agent_runs)')
            .all()
            .some((column) => column.name === 'toolCallExtras')
    ) {
        ready.add(db);
    }
    return ready.has(db);
}

interface Entry {
    source: string;
    value: unknown;
}

/** A run's stored extras, by tool call ID; none when the column holds no JSON object. */
function entriesOf(text: string | null | undefined): Map<string, Entry> {
    const entries = new Map<string, Entry>();
    if (!text) {
        return entries;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return entries;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return entries;
    }
    for (const [id, entry] of Object.entries(parsed)) {
        if (entry && typeof entry === 'object' && typeof (entry as Entry).source === 'string') {
            entries.set(id, { source: (entry as Entry).source, value: (entry as Entry).value });
        }
    }
    return entries;
}

/**
 * A turn's tool calls' provider extras (`withToolCallExtras`), kept with its
 * run in `agent_runs.toolCallExtras` (the Runs module's, migration 6): a
 * column, not events, so no reader of the conversation ever gets them. On
 * the runner's own connection, as `agent_runs` and `run_refs` are written
 * (`LocalAgentRunner`): one autocommit statement per call. A read or write
 * that fails is skipped, never failing the turn.
 *
 * A run gets back what it kept itself, and what earlier runs of the thread
 * kept when they were started by the same person as this one (`actor`: the
 * person this run acts for, its trace's trigger, as `toolActors` names
 * whose each message is). A run no known person started
 * (`actor` is '') gets only its own, and one stored with no known person
 * goes to no other run.
 */
export function runToolCallExtras(
    db: DatabaseSync,
    runId: string,
    threadId: string,
    actor: () => string,
): ToolCallExtrasStore {
    return {
        load(source) {
            const found = new Map<string, unknown>();
            try {
                if (!hasColumn(db)) {
                    return found;
                }
                const person = actor();
                const rows = db
                    .prepare(
                        `SELECT runId,
           CASE WHEN json_valid(trace) THEN json_extract(trace, '$.trigger.kind') END AS kind,
           CASE WHEN json_valid(trace) THEN json_extract(trace, '$.trigger.id') END AS id,
           toolCallExtras
         FROM agent_runs WHERE threadId=? AND toolCallExtras IS NOT NULL ORDER BY seq`,
                    )
                    .all(threadId) as Array<{
                    runId: unknown;
                    kind: unknown;
                    id: unknown;
                    toolCallExtras: string | null;
                }>;
                for (const row of rows) {
                    const same =
                        row.runId === runId ||
                        (person !== '' && row.kind === 'person' && typeof row.id === 'string' && row.id === person);
                    if (!same) {
                        continue;
                    }
                    for (const [id, entry] of entriesOf(row.toolCallExtras)) {
                        if (entry.source === source) {
                            found.set(id, entry.value);
                        }
                    }
                }
            } catch {
                // A busy or older database: the turn goes without them.
            }
            return found;
        },
        save(toolCallId, source, value) {
            try {
                if (!hasColumn(db)) {
                    return;
                }
                const row = db.prepare('SELECT toolCallExtras FROM agent_runs WHERE runId=?').get(runId) as
                    | { toolCallExtras: string | null }
                    | undefined;
                if (!row) {
                    return;
                }
                const entries = entriesOf(row.toolCallExtras);
                entries.set(toolCallId, { source, value });
                const text = JSON.stringify(Object.fromEntries(entries));
                if (Buffer.byteLength(text, 'utf8') > RUN_MAX_BYTES) {
                    console.error(
                        `Run ${runId.slice(0, 64)}: provider extra_content not kept, the run's limit reached`,
                    );
                    return;
                }
                db.prepare('UPDATE agent_runs SET toolCallExtras=? WHERE runId=?').run(text, runId);
            } catch {
                // A busy or older database must not fail the turn.
            }
        },
    };
}
