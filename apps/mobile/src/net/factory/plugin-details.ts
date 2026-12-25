// What the plugin's views leave out, and the app reads back on demand (socio-78 PR 6a). A machine's push carries
// labels only (socio-plugins factory/broker/src/link-app.ts `phoneViews`): an approval's text is cut to its tool's
// name, without an AskUserQuestion's questions or an elicitation's form, and a session's last reply is left out.
// The transport reads each from its machine (`/api/approval?id=`, `/api/session?id=`) and puts it back where the
// broker's own phone API has it, made the way the broker makes it (broker.ts `waiting`, `askedQuestions`,
// `askedForm`; agent/src/elicit.ts `formFields`). Node-only, like the rest of src/net.

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/** The broker's clip: at most `n` characters, the last an ellipsis when cut. */
export function clip(text: string, n: number): { readonly text: string; readonly more: boolean } {
    return text.length > n ? { text: `${text.slice(0, n - 1)}…`, more: true } : { text, more: false };
}

/** An approval's whole request: its tool and input, and the questions and form when the broker's read sent them. */
export interface ApprovalRequest {
    readonly tool: string;
    readonly input: unknown;
    /** The broker's own questions (null for another tool), from a broker with socio-plugins#288; else absent. */
    readonly questions?: unknown[] | null;
    /** The broker's own form (null for another tool), likewise. */
    readonly form?: Json | null;
}

/** An approval's whole request (`/api/approval?id=`), or null when it can't be read. */
export function readRequest(detail: unknown): ApprovalRequest | null {
    if (!isRecord(detail) || typeof detail.tool !== 'string' || typeof detail.input !== 'string') {
        return null;
    }
    let input: unknown;
    try {
        input = JSON.parse(detail.input) as unknown;
    } catch {
        return null;
    }
    // A broker that reads its questions and form sends them for every approval, absent for another tool.
    const sent = 'questions' in detail || 'form' in detail;
    return {
        tool: detail.tool,
        input,
        ...(sent
            ? {
                  questions: Array.isArray(detail.questions) ? detail.questions : null,
                  form: isRecord(detail.form) ? detail.form : null,
              }
            : {}),
    };
}

/** The waiting list's text for a request, as the broker writes it: the tool, then its input as JSON. */
export function requestText(request: { readonly tool: string; readonly input: unknown }) {
    return clip(`${request.tool} ${JSON.stringify(request.input ?? {})}`, 600);
}

/** An AskUserQuestion's questions, each with its choices (broker.ts `askedQuestions`); null for any other tool. */
export function askedQuestions(request: { readonly tool: string; readonly input: unknown }): unknown[] | null {
    const input = isRecord(request.input) ? request.input : {};
    if (request.tool !== 'AskUserQuestion' || !Array.isArray(input.questions)) {
        return null;
    }
    return input.questions.slice(0, 8).map((raw: unknown) => {
        const q = isRecord(raw) ? raw : {};
        const options = Array.isArray(q.options) ? q.options : [];
        return {
            question: String(q.question ?? ''),
            header: String(q.header ?? ''),
            multi: q.multiSelect === true,
            options: options.slice(0, 12).map((rawOption: unknown) => {
                const o = isRecord(rawOption) ? rawOption : {};
                return { label: String(o.label ?? ''), description: String(o.description ?? '') };
            }),
        };
    });
}

/** The fields a phone shows of a form, at most (elicit.ts `MAX_SHOWN_FIELDS`). */
const MAX_SHOWN_FIELDS = 100;

/** An elicitation's form (broker.ts `askedForm`); null for any other tool. */
export function askedForm(request: { readonly tool: string; readonly input: unknown }): Json | null {
    if (request.tool !== 'Elicitation') {
        return null;
    }
    const input = isRecord(request.input) ? request.input : {};
    return { message: String(input.message ?? '').slice(0, 1000), ...formFields(input.schema) };
}

function formFields(schema: unknown): { fields: Json[]; more: boolean } {
    if (!isRecord(schema) || !isRecord(schema.properties)) {
        return { fields: [], more: false };
    }
    const required = new Set(Array.isArray(schema.required) ? schema.required : []);
    const all = Object.entries(schema.properties);
    const fields = all.slice(0, MAX_SHOWN_FIELDS).map(([name, raw]) => {
        const p = isRecord(raw) ? raw : {};
        const options =
            Array.isArray(p.enum) && p.enum.length > 0 && p.enum.every((o) => typeof o === 'string')
                ? (p.enum as string[])
                : null;
        const type =
            options !== null
                ? 'enum'
                : typeof p.type === 'string' && ['string', 'number', 'integer', 'boolean'].includes(p.type)
                  ? p.type
                  : 'unsupported';
        return { name, type, options, title: String(p.title ?? name).slice(0, 200), required: required.has(name) };
    });
    return { fields, more: all.length > MAX_SHOWN_FIELDS };
}
