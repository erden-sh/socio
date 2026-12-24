// Must stay first: see packages/foundation/src/no-vendor-telemetry.ts.
import '@socio/foundation/no-vendor-telemetry';
import { convertSchemaToJsonSchema, isStandardSchema, type ChatMiddleware, type StandardSchemaV1 } from '@tanstack/ai';

import { isCredentialKey, LogRedactor } from '@socio/foundation/apps/log-redact';
import { reportFailure } from '@socio/foundation/observability/failures';
import { numberFromText, structuredFromText } from '@socio/foundation/turns/text-values';
import type {
    TraceInputIssue,
    TraceInputPath,
    TraceInputRepair,
    TraceInputType,
    TraceToolInput,
} from '@socio/shared/runs/run-trace';

/**
 * A narrow, logged repair of server tool inputs. The library's own repair
 * (`repairToolInput`) stays off: it reads `null` as `""`, `0` or `false`, or
 * drops the field, so `computer_files_write {contents: null}` could empty a
 * file. Models' real mistakes are mostly numbers sent as text
 * (`timeoutMs: "18000"`), and each costs a round while the model retries.
 *
 * When an input fails its schema, one pass reads only these, and only where
 * the schema's issue points:
 * - a string where the schema wants a number, when the whole string is a
 *   finite JSON number literal (`"18000"`, `"-2.5"`, `"1e3"`); where it wants
 *   an integer, plain digits only (`"1e3"`, `"1.0"` and `"1.5"` stay text);
 * - exactly `"true"` or `"false"` where the schema wants a boolean.
 *
 * Nothing else changes: `null` and missing fields are never touched, no field
 * is added, dropped or defaulted, and an empty or other string is never read
 * as zero or false. A value whose schema allows text, or any reading but
 * the one number or boolean (`$ref`, `allOf`, `not`, `if`, a union with a
 * string or object branch), stays as it is. Values are found only through the
 * properties a schema declares and the items of a plain array. When the
 * repaired input passes the schema, the tool runs with it; otherwise the
 * input stays as the model sent it and the model gets the schema error.
 *
 * - a string where the schema wants an array or an object (and nothing
 *   else but `null`), when the whole string is JSON of that kind (`"[]"`,
 *   `"{\"a\": 1}"`). Malformed JSON, or JSON of another kind, stays text.
 *
 * With `tool-call-recovery` on for the turn's person, an input that still
 * fails goes back to the model as an error that names each field, what it
 * wanted and what it got, and how to fix it (`toolInputError`), instead of
 * the library's.
 *
 * A repaired call's result tells the model what was read (`coerced`, by
 * field name only: `params: JSON text read as an array`), so it learns the
 * shape. The server log names each field and how it was read, never a
 * value the model sent: a number or boolean's field and kind only, and a
 * JSON array or object's shape (`originalText`): each string as its length,
 * each number and boolean as its type, `null`, and only the keys the tool's
 * schema declares (any other key as its position).
 *
 * Every schema failure is traced (`tool_input`): the tool, each issue's path,
 * code and expected and received types, and the repair, if it fixed the
 * input. Never a text value: only the number and boolean text it repaired,
 * and JSON text's field paths, never its content.
 */

/** Issues a trace entry lists; the rest are counted. */
const MAX_ISSUES = 10;
/** Path segments a trace entry keeps. */
const MAX_PATH = 8;
/** Characters of a declared property name a path keeps. */
const MAX_NAME = 64;
/**
 * The issue codes a trace keeps (zod 4's); any other is `invalid`. A
 * schema may word its own issues, so nothing it says is kept as it is.
 */
export const ISSUE_CODES: ReadonlySet<string> = new Set([
    'invalid_type',
    'too_big',
    'too_small',
    'invalid_format',
    'not_multiple_of',
    'unrecognized_keys',
    'invalid_union',
    'invalid_key',
    'invalid_element',
    'invalid_value',
    'custom',
]);
/** The expected types a trace keeps. */
export const EXPECTED_TYPES: ReadonlySet<string> = new Set([
    'string',
    'number',
    'int',
    'integer',
    'bigint',
    'boolean',
    'object',
    'array',
    'null',
    'undefined',
    'date',
    'nan',
    'symbol',
    'function',
    'map',
    'set',
    'tuple',
    'record',
]);
/** Call IDs a trace or log keeps: a provider's short token, never free text. */
export const CALL_ID = /^[\w.:-]{1,64}$/;

/** Schema keywords that make a value's reading ambiguous: no repair there or below. */
const AMBIGUOUS = ['$ref', '$dynamicRef', 'allOf', 'not', 'if', 'then', 'else', 'dependentSchemas', 'prefixItems'];
/** The types a value can be repaired to, with `null` as a union's other branch. */
const SCALARS = new Set(['number', 'integer', 'boolean', 'null']);

type JsonSchema = Record<string, unknown>;

const isObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);

export { numberFromText };

/** Whether `text` is one a repair reads: a number literal, `true` or `false`. */
export const isRepairText = (text: string) =>
    text === 'true' || text === 'false' || numberFromText(text, false) !== undefined;

/**
 * The scalar types a schema node allows, when it allows nothing else: a
 * `type` of only number, integer, boolean or null, or a union of such nodes.
 * Undefined for anything else, a string or object branch included.
 */
function scalarTypes(node: unknown, nested = false): Set<string> | undefined {
    if (!isObject(node) || AMBIGUOUS.some((key) => key in node)) {
        return undefined;
    }
    const branches = node.anyOf ?? node.oneOf;
    if (branches !== undefined) {
        if (nested || node.type !== undefined || !Array.isArray(branches) || (node.anyOf && node.oneOf)) {
            return undefined;
        }
        const types = new Set<string>();
        for (const branch of branches) {
            const inner = scalarTypes(branch, true);
            if (!inner) {
                return undefined;
            }
            inner.forEach((type) => types.add(type));
        }
        return types;
    }
    const types = typeof node.type === 'string' ? [node.type] : node.type;
    if (!Array.isArray(types) || !types.length || !types.every((type) => SCALARS.has(type as string))) {
        return undefined;
    }
    return new Set(types as string[]);
}

/**
 * The one structured type a schema node wants, `array` or `object`, when it
 * allows nothing else but `null`: a `type` of it (with `null`), or a union
 * of such nodes. Undefined for anything else.
 */
function structuredType(node: unknown, nested = false): 'array' | 'object' | undefined {
    if (!isObject(node) || AMBIGUOUS.some((key) => key in node)) {
        return undefined;
    }
    const branches = node.anyOf ?? node.oneOf;
    if (branches !== undefined) {
        if (nested || node.type !== undefined || !Array.isArray(branches) || (node.anyOf && node.oneOf)) {
            return undefined;
        }
        const kinds = new Set<string>();
        for (const branch of branches) {
            if (isObject(branch) && branch.type === 'null' && Object.keys(branch).length === 1) {
                continue;
            }
            const kind = structuredType(branch, true);
            if (!kind) {
                return undefined;
            }
            kinds.add(kind);
        }
        return kinds.size === 1 ? ([...kinds][0] as 'array' | 'object') : undefined;
    }
    const types = (typeof node.type === 'string' ? [node.type] : Array.isArray(node.type) ? node.type : []).filter(
        (type) => type !== 'null',
    );
    return types.length === 1 && (types[0] === 'array' || types[0] === 'object') ? types[0] : undefined;
}

/** What `text` reads as under `types`, when it reads as exactly one value. */
function reading(text: string, types: Set<string>): number | boolean | undefined {
    // Compared with Object.is, so "-0" stays -0.
    const readings: Array<number | boolean> = [];
    const add = (value: number | boolean) => {
        if (!readings.some((other) => Object.is(other, value))) {
            readings.push(value);
        }
    };
    if (types.has('boolean') && (text === 'true' || text === 'false')) {
        add(text === 'true');
    }
    for (const type of ['number', 'integer']) {
        const value = types.has(type) ? numberFromText(text, type === 'integer') : undefined;
        if (value !== undefined) {
            add(value);
        }
    }
    return readings.length === 1 ? readings[0] : undefined;
}

/** A field whose JSON text was read as the array or object its schema wants. */
interface ParsedText {
    path: Array<string | number>;
    kind: 'array' | 'object';
    /** What the text was read as; the text itself is never kept. */
    value: unknown;
}

const pathKey = (path: ReadonlyArray<string | number>) => JSON.stringify(path.map(String));

/** A log line's (and a model-facing error's) form of a path. */
const shownPath = (path: TraceInputPath) => path.join('.') || '(input)';

/**
 * `value` with each number or boolean text read, where `wanted` (the
 * failed paths) and the schema both point to it. Copies only what changes.
 */
function repairValue(
    value: unknown,
    node: unknown,
    path: Array<string | number>,
    wanted: ReadonlySet<string>,
    repairs: Array<{ path: Array<string | number>; from: string; to: number | boolean }>,
    /** Where JSON text was read as an array or object, and the text; undefined when that reading is off. */
    parsed?: ParsedText[],
): unknown {
    if (typeof value === 'string') {
        const kind = parsed && wanted.has(pathKey(path)) ? structuredType(node) : undefined;
        const structured = kind && structuredFromText(value, kind);
        if (structured) {
            parsed!.push({ path: [...path], kind: kind!, value: structuredClone(structured) });
            return structured;
        }
        const types = wanted.has(pathKey(path)) ? scalarTypes(node) : undefined;
        const to = types && reading(value, types);
        if (to === undefined) {
            return value;
        }
        repairs.push({ path: [...path], from: value, to });
        return to;
    }
    // Only where the schema says plainly what is inside.
    if (!isObject(node) || AMBIGUOUS.some((key) => key in node) || 'anyOf' in node || 'oneOf' in node) {
        return value;
    }
    if (Array.isArray(value)) {
        if (!isObject(node.items)) {
            return value;
        }
        let copy: unknown[] | undefined;
        value.forEach((item, index) => {
            const next = repairValue(item, node.items, [...path, index], wanted, repairs, parsed);
            if (next !== item) {
                (copy ??= [...value])[index] = next;
            }
        });
        return copy ?? value;
    }
    if (isObject(value) && isObject(node.properties)) {
        let copy: Record<string, unknown> | undefined;
        for (const [key, property] of Object.entries(node.properties)) {
            if (key === '__proto__' || !Object.hasOwn(value, key)) {
                continue;
            }
            const next = repairValue(value[key], property, [...path, key], wanted, repairs, parsed);
            if (next !== value[key]) {
                (copy ??= { ...value })[key] = next;
            }
        }
        return copy ?? value;
    }
    return value;
}

/** The nodes a path segment may be declared in: the node, or a union's branches. */
const declaring = (node: unknown): JsonSchema[] =>
    !isObject(node)
        ? []
        : [node, ...[node.anyOf, node.oneOf, node.allOf].flatMap((list) => (Array.isArray(list) ? list : []))].filter(
              isObject,
          );

/**
 * An issue's path as a trace keeps it: property names the schema declares,
 * array indexes, and `*` for any other key (a record's key is the model's).
 */
export function tracePath(path: ReadonlyArray<string | number>, schema: unknown): TraceInputPath {
    const out: TraceInputPath = [];
    let node: unknown = schema;
    for (const segment of path.slice(0, MAX_PATH)) {
        const nodes = declaring(node);
        const list = nodes.find((candidate) => candidate.type === 'array' || 'items' in candidate);
        if (list && (typeof segment === 'number' || /^\d{1,9}$/.test(segment))) {
            out.push(Number(segment));
            node = Array.isArray(list.items) ? list.items[Number(segment)] : list.items;
            continue;
        }
        const owner =
            typeof segment === 'string'
                ? nodes.find(
                      (candidate) => isObject(candidate.properties) && Object.hasOwn(candidate.properties, segment),
                  )
                : undefined;
        if (owner && typeof segment === 'string' && segment.length <= MAX_NAME) {
            out.push(segment);
            node = (owner.properties as JsonSchema)[segment];
            continue;
        }
        out.push('*');
        node = undefined;
    }
    return out;
}

/** The JSON type of the value at `path` in `input`. */
function typeAt(input: unknown, path: ReadonlyArray<string | number>): TraceInputType {
    let value: unknown = input;
    for (const segment of path) {
        if (Array.isArray(value)) {
            value = value[Number(segment)];
        } else if (isObject(value) && Object.hasOwn(value, String(segment))) {
            value = value[String(segment)];
        } else {
            return 'missing';
        }
    }
    if (value === undefined) {
        return 'missing';
    }
    if (value === null) {
        return 'null';
    }
    if (Array.isArray(value)) {
        return 'array';
    }
    const type = typeof value;
    return type === 'string' || type === 'number' || type === 'boolean' ? type : 'object';
}

/** A Standard Schema issue's path, its segments as plain keys. */
const issuePath = (issue: StandardSchemaV1.Issue): Array<string | number> | undefined =>
    issue.path?.map((segment) => {
        const key = typeof segment === 'object' && segment !== null ? segment.key : segment;
        return typeof key === 'number' ? key : String(key);
    });

/** An issue as a trace keeps it: its path, code and types, never its message. */
function traceIssue(issue: StandardSchemaV1.Issue, input: unknown, schema: unknown): TraceInputIssue {
    const path = issuePath(issue) ?? [];
    const { code, expected } = issue as { code?: unknown; expected?: unknown };
    const kind = typeof code === 'string' && ISSUE_CODES.has(code) ? code : 'invalid';
    return {
        path: tracePath(path, schema),
        code: kind,
        ...(kind === 'invalid_type' && typeof expected === 'string' && EXPECTED_TYPES.has(expected)
            ? { expected }
            : {}),
        received: typeAt(input, path),
    };
}

/** Each schema's input JSON Schema, read once; null when it has none. */
const jsonSchemas = new WeakMap<object, JsonSchema | null>();

function jsonSchemaOf(schema: StandardSchemaV1): JsonSchema | undefined {
    let json = jsonSchemas.get(schema);
    if (json === undefined) {
        try {
            const converted = convertSchemaToJsonSchema(schema as never, { io: 'input' }) as unknown;
            json = isObject(converted) ? converted : null;
        } catch {
            json = null;
        }
        jsonSchemas.set(schema, json);
    }
    return json ?? undefined;
}

/** What the check of one input found: nothing wrong, or its issues and repair. */
export type ToolInputCheck =
    | { valid: true }
    | {
          valid: false;
          issues: TraceInputIssue[];
          more: number;
          /**
           * The input with its number, boolean and JSON text read, when
           * that passes the schema. `parsed` lists the fields whose JSON
           * text was read (for the trace); `structured` has what each was
           * read as too, for the log's shape only (`originalText`), never
           * the text.
           */
          repaired?: {
              input: unknown;
              repairs: TraceInputRepair[];
              parsed?: TraceInputPath[];
              structured?: Array<{ path: TraceInputPath; kind: 'array' | 'object'; value: unknown }>;
          };
          /** The model-facing error of the failure (`toolInputError`), when asked for. */
          error?: string;
      };

/** What `checkToolInput` does besides the number and boolean repair. */
export interface ToolInputCheckOptions {
    /** Reads JSON text where the schema wants an array or object; on unless false. */
    structured?: boolean;
    /** Words a failure for the model (`toolInputError`), for `tool`. */
    explain?: string;
}

/**
 * Checks a tool's input against its Standard Schema, as the library does
 * just before the tool runs, and tries the repair when it fails.
 */
export async function checkToolInput(
    schema: StandardSchemaV1,
    received: unknown,
    options: ToolInputCheckOptions = {},
): Promise<ToolInputCheck> {
    // A copy: a schema's preprocess may change what it checks, and the
    // library checks the input again before the tool runs.
    const input = structuredClone(received);
    const first = await schema['~standard'].validate(structuredClone(input));
    if (!first.issues) {
        return { valid: true };
    }
    const json = jsonSchemaOf(schema);
    const issues = first.issues.slice(0, MAX_ISSUES).map((issue) => traceIssue(issue, input, json));
    const more = Math.max(0, first.issues.length - MAX_ISSUES);
    // Worded from the first failure: what the model sent.
    const failed = (): ToolInputCheck => ({
        valid: false,
        issues,
        more,
        ...(options.explain !== undefined ? { error: toolInputError(options.explain, first.issues, input, json) } : {}),
    });
    if (!json) {
        return failed();
    }
    const wanted = new Set(first.issues.map(issuePath).flatMap((path) => (path?.length ? [pathKey(path)] : [])));
    const repairs: Array<{ path: Array<string | number>; from: string; to: number | boolean }> = [];
    const parsed: ParsedText[] | undefined = options.structured === false ? undefined : [];
    const repaired = repairValue(input, json, [], wanted, repairs, parsed);
    let fixed = false;
    try {
        fixed =
            repairs.length + (parsed?.length ?? 0) > 0 &&
            !(await schema['~standard'].validate(structuredClone(repaired))).issues;
    } catch {
        // The failure stands, and is traced.
    }
    if (!fixed) {
        return failed();
    }
    return {
        valid: false,
        issues,
        more,
        repaired: {
            input: repaired,
            repairs: repairs.map(({ path, from, to }) => ({ path: tracePath(path, json), from, to })),
            ...(parsed?.length
                ? {
                      parsed: parsed.map(({ path }) => tracePath(path, json)),
                      structured: parsed.map(({ path, kind, value }) => ({ path: tracePath(path, json), kind, value })),
                  }
                : {}),
        },
    };
}

/** Issues a model-facing error names; the rest are counted. */
const MAX_ERROR_ISSUES = 6;

/** How a value of each JSON type is sent, for the error's fix. */
const SEND: Record<string, string> = {
    array: 'a JSON array such as []',
    object: 'a JSON object such as {}',
    string: 'a string in quotes',
    number: 'a number without quotes',
    int: 'a whole number without quotes',
    integer: 'a whole number without quotes',
    boolean: 'true or false without quotes',
    null: 'null',
};

/** What a received JSON type is called in the error. */
const RECEIVED: Record<TraceInputType, string> = {
    string: 'a string',
    number: 'a number',
    boolean: 'a boolean',
    array: 'an array',
    object: 'an object',
    null: 'null',
    missing: 'nothing',
};

/** The structured fields of a zod 4 issue the error reads; never its message. */
interface IssueFields {
    code?: unknown;
    expected?: unknown;
    origin?: unknown;
    minimum?: unknown;
    maximum?: unknown;
    inclusive?: unknown;
    values?: unknown;
    format?: unknown;
    divisor?: unknown;
}

/** Characters of the allowed values an error lists. */
const MAX_VALUES_TEXT = 200;
/** Formats an error names: zod 4's own, never a schema's free text. */
const FORMATS = new Set(['email', 'url', 'uuid', 'date', 'datetime', 'time', 'duration', 'ipv4', 'ipv6', 'base64']);

/** What a limit counts, by the issue's origin. */
const unit = (origin: unknown) =>
    origin === 'string' ? ' characters' : origin === 'array' || origin === 'set' ? ' items' : '';

/**
 * How to fix an issue that is not a type error, from its structured
 * fields only: its code, limits, allowed values and format. Never the
 * issue's message, which a schema's own wording may fill with the rejected
 * value; a custom check, or a code not read here, gets a line that names
 * no value at all.
 */
function issueFix(issue: IssueFields): string {
    const { code, origin } = issue;
    const limit = (value: unknown) =>
        typeof value === 'number' || typeof value === 'bigint' ? String(value) : undefined;
    if (code === 'unrecognized_keys') {
        return 'remove the fields this tool does not have';
    }
    if (code === 'too_big' && limit(issue.maximum) !== undefined) {
        return `send ${issue.inclusive === false ? 'less than' : 'at most'} ${limit(issue.maximum)}${unit(origin)}`;
    }
    if (code === 'too_small' && limit(issue.minimum) !== undefined) {
        return `send ${issue.inclusive === false ? 'more than' : 'at least'} ${limit(issue.minimum)}${unit(origin)}`;
    }
    if (code === 'not_multiple_of' && limit(issue.divisor) !== undefined) {
        return `send a multiple of ${limit(issue.divisor)}`;
    }
    if (code === 'invalid_value' && Array.isArray(issue.values) && issue.values.length) {
        // The schema's own options (an enum, a literal), never the input.
        const options = issue.values
            .filter((value) => ['string', 'number', 'boolean'].includes(typeof value) || value === null)
            .map((value) => JSON.stringify(value))
            .join(', ');
        if (options && options.length <= MAX_VALUES_TEXT) {
            return `send one of ${options}`;
        }
    }
    if (code === 'invalid_format' && typeof issue.format === 'string' && FORMATS.has(issue.format)) {
        return `send a valid ${issue.format}`;
    }
    return "not accepted; check the tool's description for its format";
}

/**
 * A failed input's error, for the model (`tool-call-recovery`): one short
 * line a field, with what it wanted, what it got and how to fix it
 * (`params: send a JSON array such as [], not a string`). Built from each
 * issue's structured fields only (`issueFix`): the property names the
 * schema declares (`tracePath`), types, limits and allowed options, never
 * an issue's message nor a value the model sent.
 */
export function toolInputError(
    tool: string,
    issues: readonly StandardSchemaV1.Issue[],
    input: unknown,
    schema: JsonSchema | undefined,
): string {
    const lines = issues.slice(0, MAX_ERROR_ISSUES).map((issue) => {
        const path = issuePath(issue) ?? [];
        const field = shownPath(tracePath(path, schema));
        const received = typeAt(input, path);
        const { code, expected } = issue as IssueFields;
        if (code === 'invalid_type' && typeof expected === 'string' && SEND[expected]) {
            return received === 'missing'
                ? `${field}: required; send ${SEND[expected]}`
                : `${field}: send ${SEND[expected]}, not ${RECEIVED[received]}`;
        }
        return `${field}: ${issueFix(issue as IssueFields)}`;
    });
    const rest = issues.length - lines.length;
    return [
        `The input of this ${tool} call did not match its schema, so the tool did not run. Fix these fields and call it again:`,
        ...lines.map((line) => `- ${line}`),
        ...(rest > 0 ? [`- and ${rest} more`] : []),
    ].join('\n');
}

/** What each kind of repair is called in a `coerced` note and the log. */
const READ_AS = {
    number: 'text read as a number',
    boolean: 'text read as a boolean',
    array: 'JSON text read as an array',
    object: 'JSON text read as an object',
} as const;

/**
 * The repair's note for the model, one line a field (`params: JSON text
 * read as an array`, `maxRows: text read as a number`): the property
 * names the schema declares (`tracePath`) and the kind of reading, never a
 * value.
 */
export function coercedNotes(repaired: NonNullable<Extract<ToolInputCheck, { valid: false }>['repaired']>): string[] {
    return [
        ...repaired.repairs.map(
            ({ path, to }) => `${shownPath(path)}: ${READ_AS[typeof to === 'boolean' ? 'boolean' : 'number']}`,
        ),
        ...(repaired.structured ?? []).map(({ path, kind }) => `${shownPath(path)}: ${READ_AS[kind]}`),
    ];
}

/**
 * A tool's result with the repair's notes for the model: a `coerced` list
 * on a plain object result (unless it has one of its own), a last line on a
 * text result. Any other result (an array, a number, `null`) is the tool's
 * as it is: a field there would change its shape.
 */
export function withCoercedNote(result: unknown, notes: readonly string[]): unknown {
    if (!notes.length) {
        return result;
    }
    if (typeof result === 'string') {
        return `${result}\n\n(Input coerced: ${notes.join('; ')}. Send these fields in that form next time.)`;
    }
    if (isObject(result) && !Object.hasOwn(result, 'coerced')) {
        const proto = Object.getPrototypeOf(result) as unknown;
        if (proto === Object.prototype || proto === null) {
            return { ...result, coerced: [...notes] };
        }
    }
    return result;
}

/** Characters of a logged value the log keeps. */
const MAX_ORIGINAL = 120;
/** How deep, and how many items and keys, a logged value keeps. */
const MAX_LOG_DEPTH = 6;
const MAX_LOG_ITEMS = 20;
const REDACTED = '[redacted]';
const redactor = new LogRedactor();

/** Each JSON Schema's declared property names, read once. */
const schemaNames = new WeakMap<object, ReadonlySet<string>>();

/**
 * Every property name `schema` declares, at any depth: the keys of each
 * `properties`, through `items` (one schema or a tuple's list), `anyOf`,
 * `oneOf`, `allOf`, an object `additionalProperties` and `$defs`. These are
 * the tool's own words, so the log may show them; any other key is the
 * model's, and may be data (an email address, a name).
 */
export function propertyNames(schema: unknown): ReadonlySet<string> {
    if (!isObject(schema)) {
        return new Set();
    }
    const cached = schemaNames.get(schema);
    if (cached) {
        return cached;
    }
    const names = new Set<string>();
    const seen = new Set<object>();
    const visit = (node: unknown) => {
        if (Array.isArray(node)) {
            node.forEach(visit);
            return;
        }
        if (!isObject(node) || seen.has(node)) {
            return;
        }
        seen.add(node);
        if (isObject(node.properties)) {
            for (const [key, property] of Object.entries(node.properties)) {
                names.add(key);
                visit(property);
            }
        }
        visit(node.items);
        visit(node.anyOf);
        visit(node.oneOf);
        visit(node.allOf);
        visit(node.additionalProperties);
        for (const defs of [node.$defs, node.definitions]) {
            if (isObject(defs)) {
                Object.values(defs).forEach(visit);
            }
        }
    };
    visit(schema);
    schemaNames.set(schema, names);
    return names;
}

/**
 * A parsed value as the log may show it: its shape only, never a value the
 * model sent. Every string is `<text N>`, its length, since text may hold
 * anything (a request body, embedded JSON, a credential) no pattern finds
 * every form of; every number is `<number>` and every boolean `<boolean>`
 * (a number may be a phone number or an account id); `null` stays. A key
 * stays only when the tool's schema declares it as a property name
 * (`names`, from `propertyNames`); any other key is `<key N>`, its position
 * in its object, since a map's keys may be data (an email address). The
 * value of every key named like a credential (`isCredentialKey`, at any
 * depth) is `[redacted]` whatever it is; depth, items and keys are cut.
 */
function loggable(value: unknown, names: ReadonlySet<string>, depth = 0): unknown {
    if (value === null) {
        return null;
    }
    if (typeof value === 'number') {
        return '<number>';
    }
    if (typeof value === 'boolean') {
        return '<boolean>';
    }
    if (typeof value === 'string') {
        return `<text ${value.length}>`;
    }
    if (depth >= MAX_LOG_DEPTH) {
        return '[…]';
    }
    if (Array.isArray(value)) {
        const items = value.slice(0, MAX_LOG_ITEMS).map((item) => loggable(item, names, depth + 1));
        return value.length > MAX_LOG_ITEMS ? [...items, `(${value.length - MAX_LOG_ITEMS} more)`] : items;
    }
    if (isObject(value)) {
        const entries = Object.entries(value);
        // No prototype: a `__proto__` key the model sent stays a plain key.
        const out = Object.create(null) as Record<string, unknown>;
        for (const [index, [key, item]] of entries.slice(0, MAX_LOG_ITEMS).entries()) {
            const shown = names.has(key) ? key : `<key ${index + 1}>`;
            out[shown] = isCredentialKey(key) ? REDACTED : loggable(item, names, depth + 1);
        }
        if (entries.length > MAX_LOG_ITEMS) {
            out['…'] = `(${entries.length - MAX_LOG_ITEMS} more)`;
        }
        return out;
    }
    return `(${typeof value})`;
}

/**
 * What a field's JSON text was read as, for the log: from the parsed
 * value, never the model's text: its shape, with each string replaced by
 * its length, each number and boolean by its type, each key the tool's
 * input JSON Schema (`schema`) doesn't declare by its position, and every
 * credential-named key's value redacted (`loggable`). Without a schema,
 * every key is a position. The compact JSON then goes through the line
 * redactor (`LogRedactor`) and is cut to `MAX_ORIGINAL` characters. All of
 * it is redacted when a field on its path is named like a credential;
 * anything but a parsed array or object shows only its kind and length.
 */
export function originalText(path: TraceInputPath, value: unknown, schema?: unknown): string {
    if (path.some((segment) => typeof segment === 'string' && isCredentialKey(segment))) {
        return REDACTED;
    }
    if (!Array.isArray(value) && !isObject(value)) {
        return typeof value === 'string' ? `(text, ${value.length} characters)` : `(${typeof value})`;
    }
    let text: string;
    try {
        text = JSON.stringify(loggable(value, propertyNames(schema))) ?? '';
    } catch {
        return `(${Array.isArray(value) ? 'array' : 'object'})`;
    }
    const points = [...redactor.redact(text)];
    return points.length > MAX_ORIGINAL ? `${points.slice(0, MAX_ORIGINAL).join('')}…` : points.join('');
}

/**
 * The repair as chat middleware: before each server tool runs, its input is
 * checked; a failed one is traced (`trace`, with the call's round set by the
 * tracer), and a repaired one replaces the input and is logged, and its
 * result tells the model what was read (`withCoercedNote`). Anything
 * unexpected leaves the call to the library, as without this check.
 */
export function toolInputRepair(
    trace: (entry: Omit<TraceToolInput, 'kind' | 'round' | 'at'>) => void,
    /** `recovery`: `tool-call-recovery` is on for the turn's person (failures worded for the model). */
    options: { recovery?: boolean } = {},
): ChatMiddleware {
    /** Each repaired call's notes, until its result comes back. */
    const notes = new Map<string, string[]>();
    return {
        name: 'socio-tool-input',
        onBeforeToolCall: async (_ctx, { tool, args, toolName, toolCallId }) => {
            // Server tools only: a client tool's input goes to the browser.
            if (!tool?.execute || !isStandardSchema(tool.inputSchema)) {
                return undefined;
            }
            const name = (toolName || 'unknown').slice(0, 64);
            let check: ToolInputCheck;
            try {
                check = await checkToolInput(
                    tool.inputSchema as StandardSchemaV1,
                    args,
                    options.recovery ? { explain: name } : {},
                );
            } catch {
                return undefined;
            }
            if (check.valid) {
                return undefined;
            }
            try {
                trace({
                    name,
                    ...(CALL_ID.test(toolCallId) ? { callId: toolCallId } : {}),
                    issues: check.issues,
                    ...(check.more ? { more: check.more } : {}),
                    repaired: !!check.repaired,
                    ...(check.repaired?.repairs.length ? { repairs: check.repaired.repairs } : {}),
                    ...(check.repaired?.parsed?.length ? { parsed: check.repaired.parsed } : {}),
                });
            } catch {
                // Tracing must never affect the turn.
            }
            if (!check.repaired) {
                // The model gets what to fix, as the library's own error result.
                return check.error !== undefined ? { type: 'skip', result: { error: check.error } } : undefined;
            }
            const { repairs, structured = [] } = check.repaired;
            try {
                // The schema the check read (cached), for the keys the log may show.
                const schema = jsonSchemaOf(tool.inputSchema as StandardSchemaV1);
                reportFailure(`Model tool call ${name} (${CALL_ID.test(toolCallId) ? toolCallId : 'unknown'})`, [
                    structured.length
                        ? 'repaired input (values sent as text)'
                        : 'repaired input (number or boolean sent as text)',
                    // The field and the kind of reading, never the value: a number may be data.
                    ...(repairs.length
                        ? [
                              repairs
                                  .map(
                                      ({ path, to }) =>
                                          `${shownPath(path)}: ${READ_AS[typeof to === 'boolean' ? 'boolean' : 'number']}`,
                                  )
                                  .join(', '),
                          ]
                        : []),
                    ...structured.map(
                        ({ path, kind, value }) =>
                            `${shownPath(path)}: ${READ_AS[kind]}, now ${originalText(path, value, schema)}`,
                    ),
                ]);
            } catch {
                // Logging must never affect the turn.
            }
            if (toolCallId) {
                notes.set(toolCallId, coercedNotes(check.repaired));
            }
            return { type: 'transformArgs', args: check.repaired.input };
        },
        onAfterToolCall: (_ctx, info) => {
            const coerced = info.toolCallId ? notes.get(info.toolCallId) : undefined;
            if (!coerced) {
                return undefined;
            }
            notes.delete(info.toolCallId);
            const result = withCoercedNote(info.result, coerced);
            return result === info.result ? undefined : { type: 'replaceResult', result };
        },
    };
}
