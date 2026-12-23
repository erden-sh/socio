/**
 * Typed plugin settings (CB-395): what a manifest's `config` entry may
 * declare, and the one check the settings form and the server share.
 * Values stay strings (the plugin reads them from `PLUGIN_CONFIG`); a type
 * says how to show and check one. A field without a type is a string, as
 * every field was before. This is about usability, not secrecy: credentials
 * belong in the manifest's `secrets`.
 */
export const PLUGIN_CONFIG_TYPES = ['string', 'boolean', 'number', 'integer', 'enum', 'cron', 'url'] as const;
export type PluginConfigType = (typeof PLUGIN_CONFIG_TYPES)[number];

/**
 * The origins Socio itself knows, which a `url` setting may default to
 * (`defaultFrom`): `pluginOrigin` is the plugin's own public app origin
 * (`<scheme>://<APPS_LABEL_PREFIX><plugin>.<APPS_HOST><:port>`, with the
 * scheme and port of `APP_ORIGIN`: foundation's `appOrigin`), and
 * `siteOrigin` is the host site's (`APP_ORIGIN`). Both come from Socio's configuration, never from a
 * request's headers.
 */
export const PLUGIN_CONFIG_DEFAULT_FROM = ['pluginOrigin', 'siteOrigin'] as const;
export type PluginConfigDefaultFrom = (typeof PLUGIN_CONFIG_DEFAULT_FROM)[number];

/** The origins a `defaultFrom` setting derives from; a missing one is unknown here. */
export type PluginOrigins = Partial<Record<PluginConfigDefaultFrom, string>>;

export interface PluginConfigField {
    description: string;
    default?: string;
    /** How the value is shown and checked; `string` when absent. */
    type?: PluginConfigType;
    /** The choices of an `enum`, in order. */
    options?: string[];
    /** An empty value is refused. */
    required?: boolean;
    /** The least and the most a `number` or `integer` may be. */
    min?: number;
    max?: number;
    /** A regular expression a `string` must match in full. */
    pattern?: string;
    /**
     * A `url` setting only: with nothing saved and no `default`, the value
     * is this origin Socio knows (`PluginOrigins`), so no admin has to type
     * it. The plugin reads it in `PLUGIN_CONFIG` as if it had been saved.
     */
    defaultFrom?: PluginConfigDefaultFrom;
}

/** The most characters a value may have. */
export const PLUGIN_CONFIG_VALUE_MAX = 2000;

/** The most characters the saved settings may have as JSON, as before `defaultFrom`. */
export const PLUGIN_CONFIG_SAVED_MAX = 2000;

/**
 * The most characters `PLUGIN_CONFIG` may have with the derived origins.
 * The saved part stays within `PLUGIN_CONFIG_SAVED_MAX`, and the derived
 * part within `PLUGIN_CONFIG_DEFAULT_FROM_FIELDS` × (key + origin + quotes),
 * so a configuration that was valid stays valid. The socket proxy takes an
 * env entry of up to 4100 characters.
 */
export const PLUGIN_CONFIG_ENV_MAX = 4000;

/** The most `defaultFrom` settings a manifest may declare, and the longest name one may have. */
export const PLUGIN_CONFIG_DEFAULT_FROM_FIELDS = 4;
export const PLUGIN_CONFIG_DEFAULT_FROM_KEY_MAX = 64;

/** The longest origin a setting derives (a DNS name is at most 253 characters). */
export const PLUGIN_ORIGIN_MAX = 300;

/**
 * `value` as an origin (`https://host[:port]`), or undefined when it isn't
 * an http or https URL. Socio's configured origins pass through here, so a
 * stray path or trailing slash never reaches a plugin.
 */
export function originOf(value: string | undefined): string | undefined {
    if (typeof value !== 'string' || value.trim() === '' || value.length > PLUGIN_CONFIG_VALUE_MAX) {
        return undefined;
    }
    try {
        const url = new URL(value.trim());
        return (url.protocol === 'https:' || url.protocol === 'http:') &&
            url.hostname &&
            url.origin.length <= PLUGIN_ORIGIN_MAX
            ? url.origin
            : undefined;
    } catch {
        return undefined;
    }
}

/** The origins as `defaultFrom` uses them: each one normalized, an unusable or blank one left out. */
export function pluginOrigins(given: PluginOrigins | undefined): PluginOrigins {
    const origins: PluginOrigins = {};
    for (const key of PLUGIN_CONFIG_DEFAULT_FROM) {
        const origin = originOf(given?.[key]);
        if (origin) {
            origins[key] = origin;
        }
    }
    return origins;
}

/** The value a `defaultFrom` field derives from `origins`; '' when it has none or the origin is unknown. */
export function derivedConfigValue(
    field: Pick<PluginConfigField, 'defaultFrom' | 'type'> | undefined,
    origins: PluginOrigins | undefined,
): string {
    if (!field?.defaultFrom || configType(field) !== 'url') {
        return '';
    }
    return originOf(origins?.[field.defaultFrom]) ?? '';
}

/** Each `defaultFrom` field's derived value, by key, when its origin is known and it has no fixed `default`. */
export function derivedConfig(
    fields: Readonly<Record<string, PluginConfigField>> | undefined,
    origins: PluginOrigins | undefined,
): Record<string, string> {
    const derived: Record<string, string> = {};
    for (const [key, field] of Object.entries(fields ?? {})) {
        const value = field.default ? '' : derivedConfigValue(field, origins);
        if (value !== '') {
            derived[key] = value;
        }
    }
    return derived;
}

/**
 * The settings a plugin reads (`PLUGIN_CONFIG`, a bundled plugin's
 * `config()`): the saved ones, and each `defaultFrom` field's derived
 * origin when nothing is saved and it has no fixed `default`, so the plugin
 * reads a derived origin the same way as a saved one. Other unsaved fields
 * (a fixed default included) stay out, as before: the plugin applies its
 * own defaults.
 */
export function effectivePluginConfig(
    fields: Readonly<Record<string, PluginConfigField>> | undefined,
    config: Readonly<Record<string, string>>,
    origins: PluginOrigins | undefined,
): Record<string, string> {
    const effective: Record<string, string> = { ...config };
    for (const [key, field] of Object.entries(fields ?? {})) {
        const saved = Object.hasOwn(config, key) ? (config[key] ?? '') : '';
        if (!field.defaultFrom || field.default || saved.trim() !== '') {
            continue;
        }
        const value = derivedConfigValue(field, origins);
        if (value !== '') {
            effective[key] = value;
        }
    }
    return effective;
}

export const configType = (field: Pick<PluginConfigField, 'type'>): PluginConfigType => field.type ?? 'string';

/** The value a field starts at when nothing is saved: its default, else empty (off for a switch). */
export const BOOLEAN_VALUES = ['true', 'false'] as const;

const CRON_MACROS = new Set(['@yearly', '@annually', '@monthly', '@weekly', '@daily', '@midnight', '@hourly']);
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function cronPart(part: string, min: number, max: number, names?: string[]): boolean {
    const value = (text: string) => {
        const named = names?.indexOf(text.toLowerCase()) ?? -1;
        if (named >= 0) {
            return named + min;
        }
        return /^\d{1,2}$/.test(text) ? Number(text) : NaN;
    };
    return part.split(',').every((item) => {
        const [range, step, extra] = item.split('/');
        if (extra !== undefined || range === undefined || range === '') {
            return false;
        }
        if (step !== undefined && !/^[1-9]\d{0,1}$/.test(step)) {
            return false;
        }
        if (range === '*') {
            return true;
        }
        const [from, to, more] = range.split('-');
        if (more !== undefined) {
            return false;
        }
        const start = value(from!);
        const end = to === undefined ? start : value(to);
        // Sunday may be 7 as well as 0.
        const top = names === WEEKDAYS ? 7 : max;
        return start >= min && start <= top && end >= start && end <= top;
    });
}

/**
 * A cron expression: five fields (minute hour day-of-month month
 * day-of-week), or six with seconds first, or one of `@hourly`, `@daily`,
 * `@weekly`, `@monthly`, `@yearly`, `@annually`, `@midnight`. Lists, ranges,
 * steps and month and weekday names (`jan`, `mon`) are allowed.
 */
export function validCron(text: string): boolean {
    const trimmed = text.trim();
    if (CRON_MACROS.has(trimmed.toLowerCase())) {
        return true;
    }
    const fields = trimmed.split(/\s+/);
    if (fields.length !== 5 && fields.length !== 6) {
        return false;
    }
    const parts = fields.length === 6 ? fields : ['0', ...fields];
    return (
        cronPart(parts[0]!, 0, 59) &&
        cronPart(parts[1]!, 0, 59) &&
        cronPart(parts[2]!, 0, 23) &&
        cronPart(parts[3]!, 1, 31) &&
        cronPart(parts[4]!, 1, 12, MONTHS) &&
        cronPart(parts[5]!, 0, 6, WEEKDAYS)
    );
}

/** An absolute http or https URL. */
export function validUrl(text: string): boolean {
    try {
        const url = new URL(text);
        return (url.protocol === 'https:' || url.protocol === 'http:') && !!url.hostname;
    } catch {
        return false;
    }
}

const NUMBER = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

/**
 * What can be wrong with a setting's value (`configValueProblem`), by a
 * stable code: the settings form shows each in the reader's language
 * (`plugins.config:value.<code>`), and a refused save sends it as the
 * `reason` of `plugins.setting_invalid`. A code keeps its meaning once
 * released; a new kind of problem gets a new code.
 */
export const PLUGIN_CONFIG_PROBLEMS = [
    'too-long',
    'required',
    'not-boolean',
    'not-number',
    'not-integer',
    'out-of-range',
    'below-min',
    'above-max',
    'not-a-choice',
    'not-cron',
    'not-url',
    'no-match',
] as const;
export type PluginConfigProblemCode = (typeof PLUGIN_CONFIG_PROBLEMS)[number];

/** A problem's values, by the names its words use: plain strings and numbers. */
export type PluginConfigProblemParams = Readonly<Record<string, string | number>>;

/** Why a value doesn't fit its field: a code, the values it names, and the English the server has always sent. */
export interface PluginConfigProblem {
    readonly code: PluginConfigProblemCode;
    readonly params: PluginConfigProblemParams;
    /** In English, as the API's `error` and the logs have it. */
    readonly message: string;
}

/** Each value problem's English, from its params. The en-US words in `plugins.config` are these, byte for byte. */
const VALUE_ENGLISH: Readonly<Record<PluginConfigProblemCode, (params: PluginConfigProblemParams) => string>> = {
    'too-long': ({ max }) => `Use at most ${max} characters.`,
    required: () => 'This setting is required.',
    'not-boolean': () => 'Use true or false.',
    'not-number': () => 'Enter a number.',
    'not-integer': () => 'Enter a whole number.',
    'out-of-range': ({ min, max }) => `Use a number from ${min} to ${max}.`,
    'below-min': ({ min }) => `Use ${min} or more.`,
    'above-max': ({ max }) => `Use ${max} or less.`,
    'not-a-choice': ({ options }) => `Choose one of: ${options}.`,
    'not-cron': () => 'Enter a cron expression, such as 0 9 * * 1-5 (minute hour day month weekday).',
    'not-url': () => 'Enter a full http or https address, such as https://example.com.',
    'no-match': () => 'This value doesn’t have the expected format.',
};

const valueProblem = (code: PluginConfigProblemCode, params: PluginConfigProblemParams = {}): PluginConfigProblem => ({
    code,
    params,
    message: VALUE_ENGLISH[code](params),
});

/** Whether `code` is a value problem this build knows (a newer server may send others). */
export const isPluginConfigProblem = (code: unknown): code is PluginConfigProblemCode =>
    (PLUGIN_CONFIG_PROBLEMS as readonly unknown[]).includes(code);

/**
 * Why `value` doesn't fit `field`, as a code with its values and the
 * English sentence, or undefined when it does. `value` is what is stored:
 * trimmed, and empty when unset (the plugin then uses its default). The
 * settings form shows it under the field and the server refuses a save with
 * it. `derived` is what a `defaultFrom` setting has with nothing saved
 * (`derivedConfigValue`): a required one is satisfied by it.
 */
export function configValueProblem(
    field: PluginConfigField,
    value: string,
    derived = '',
): PluginConfigProblem | undefined {
    if (value.length > PLUGIN_CONFIG_VALUE_MAX) {
        return valueProblem('too-long', { max: PLUGIN_CONFIG_VALUE_MAX });
    }
    if (value === '') {
        // A `defaultFrom` setting is set by its origin when that is known (`derived`).
        return field.required && !field.default && derived === '' ? valueProblem('required') : undefined;
    }
    switch (configType(field)) {
        case 'boolean':
            return value === 'true' || value === 'false' ? undefined : valueProblem('not-boolean');
        case 'number':
        case 'integer': {
            const integer = configType(field) === 'integer';
            if (!NUMBER.test(value) || !Number.isFinite(Number(value))) {
                return valueProblem(integer ? 'not-integer' : 'not-number');
            }
            const number = Number(value);
            if (integer && !Number.isInteger(number)) {
                return valueProblem('not-integer');
            }
            if (field.min !== undefined && number < field.min) {
                return field.max !== undefined
                    ? valueProblem('out-of-range', { min: field.min, max: field.max })
                    : valueProblem('below-min', { min: field.min });
            }
            if (field.max !== undefined && number > field.max) {
                return field.min !== undefined
                    ? valueProblem('out-of-range', { min: field.min, max: field.max })
                    : valueProblem('above-max', { max: field.max });
            }
            return undefined;
        }
        case 'enum':
            return field.options?.includes(value)
                ? undefined
                : valueProblem('not-a-choice', { options: (field.options ?? []).join(', ') });
        case 'cron':
            return validCron(value) ? undefined : valueProblem('not-cron');
        case 'url':
            return validUrl(value) ? undefined : valueProblem('not-url');
        case 'string':
            if (field.pattern !== undefined && !fullMatch(field.pattern, value)) {
                return valueProblem('no-match');
            }
            return undefined;
    }
}

/** `configValueProblem`'s English sentence alone, or undefined when the value fits. */
export function configValueError(field: PluginConfigField, value: string, derived = ''): string | undefined {
    return configValueProblem(field, value, derived)?.message;
}

function fullMatch(pattern: string, value: string) {
    try {
        return new RegExp(`^(?:${pattern})$`, 'u').test(value);
    } catch {
        return false;
    }
}

/** Each setting's problem, by key, for a whole config; empty when all fit. `derived` as `derivedConfig` gives it. */
export function configProblems(
    fields: Record<string, PluginConfigField>,
    config: Record<string, string>,
    derived: Readonly<Record<string, string>> = {},
) {
    const problems: Record<string, PluginConfigProblem> = {};
    for (const [key, field] of Object.entries(fields)) {
        const problem = configValueProblem(
            field,
            config[key] ?? '',
            Object.hasOwn(derived, key) ? (derived[key] ?? '') : '',
        );
        if (problem) {
            problems[key] = problem;
        }
    }
    return problems;
}

/** Each setting's error in English, by key, for a whole config; empty when all fit. */
export function configErrors(
    fields: Record<string, PluginConfigField>,
    config: Record<string, string>,
    derived: Readonly<Record<string, string>> = {},
) {
    return Object.fromEntries(
        Object.entries(configProblems(fields, config, derived)).map(([key, problem]) => [key, problem.message]),
    );
}

/**
 * What can be wrong with a manifest's `config` entry
 * (`pluginConfigFieldProblem`), by a stable code. The Plugins page shows a
 * skipped catalog entry's in the reader's language
 * (`plugins.config:manifest.<code>`). The words name manifest fields
 * (`description`, `defaultFrom`), which stay as they are.
 */
export const PLUGIN_CONFIG_FIELD_PROBLEMS = [
    'description-not-string',
    'default-not-string',
    'type-unknown',
    'required-not-boolean',
    'options-invalid',
    'options-not-enum',
    'bound-not-numeric',
    'bound-not-number',
    'min-above-max',
    'default-from-unknown',
    'default-from-not-url',
    'pattern-not-string',
    'pattern-too-long',
    'pattern-invalid',
    'default-does-not-fit',
] as const;
export type PluginConfigFieldProblemCode = (typeof PLUGIN_CONFIG_FIELD_PROBLEMS)[number];

/** What is wrong with a manifest's setting: a code, its values, and the English the catalog has always given. */
export interface PluginConfigFieldProblem {
    readonly code: PluginConfigFieldProblemCode;
    readonly params: PluginConfigProblemParams;
    /** In English, for the log and the catalog problem's `reason`. */
    readonly message: string;
    /** `default-does-not-fit`: why the default doesn't fit (its English is `params.problem`). */
    readonly value?: PluginConfigProblem;
}

/** The longest `pattern` a manifest may give. */
const PATTERN_MAX = 500;

/** Each manifest problem's English, from its params. The en-US words in `plugins.config` are these, byte for byte. */
const FIELD_ENGLISH: Readonly<Record<PluginConfigFieldProblemCode, (params: PluginConfigProblemParams) => string>> = {
    'description-not-string': () => 'description must be a string.',
    'default-not-string': () => 'default must be a string (every value is stored as one).',
    'type-unknown': ({ types }) => `type must be one of ${types}.`,
    'required-not-boolean': () => 'required must be true or false.',
    'options-invalid': () => 'an enum lists its options: 1 to 100 distinct, non-empty strings.',
    'options-not-enum': () => 'options is for an enum only.',
    'bound-not-numeric': ({ bound }) => `${bound} is for a number or an integer only.`,
    'bound-not-number': ({ bound }) => `${bound} must be a number.`,
    'min-above-max': () => 'min is above max.',
    'default-from-unknown': ({ origins }) => `defaultFrom must be one of ${origins}.`,
    'default-from-not-url': () => 'defaultFrom is for a url only.',
    'pattern-not-string': () => 'pattern is for a string only.',
    'pattern-too-long': ({ max }) => `pattern must be a regular expression of at most ${max} characters.`,
    'pattern-invalid': () => 'pattern is not a valid regular expression.',
    'default-does-not-fit': ({ problem }) => `default does not fit: ${problem}`,
};

const fieldProblem = (
    code: PluginConfigFieldProblemCode,
    params: PluginConfigProblemParams = {},
    value?: PluginConfigProblem,
): PluginConfigFieldProblem => ({
    code,
    params,
    message: FIELD_ENGLISH[code](params),
    ...(value ? { value } : {}),
});

/** Whether `code` is a manifest problem this build knows. */
export const isPluginConfigFieldProblem = (code: unknown): code is PluginConfigFieldProblemCode =>
    (PLUGIN_CONFIG_FIELD_PROBLEMS as readonly unknown[]).includes(code);

/**
 * What is wrong with a manifest's `config` entry, as a code with its values
 * and the English sentence, or undefined when it is well formed (the
 * catalog refuses the manifest with it).
 */
export function pluginConfigFieldProblem(field: Record<string, unknown>): PluginConfigFieldProblem | undefined {
    if (typeof field.description !== 'string') {
        return fieldProblem('description-not-string');
    }
    if (field.default !== undefined && typeof field.default !== 'string') {
        return fieldProblem('default-not-string');
    }
    const type = field.type ?? 'string';
    if (!(PLUGIN_CONFIG_TYPES as readonly unknown[]).includes(type)) {
        return fieldProblem('type-unknown', { types: PLUGIN_CONFIG_TYPES.join(', ') });
    }
    if (field.required !== undefined && typeof field.required !== 'boolean') {
        return fieldProblem('required-not-boolean');
    }
    if (type === 'enum') {
        const options = field.options;
        if (
            !Array.isArray(options) ||
            options.length === 0 ||
            options.length > 100 ||
            !options.every(
                (option) =>
                    typeof option === 'string' && option !== '' && option.trim() === option && option.length <= 200,
            ) ||
            new Set(options).size !== options.length
        ) {
            return fieldProblem('options-invalid');
        }
    } else if (field.options !== undefined) {
        return fieldProblem('options-not-enum');
    }
    const numeric = type === 'number' || type === 'integer';
    for (const bound of ['min', 'max'] as const) {
        if (field[bound] === undefined) {
            continue;
        }
        if (!numeric) {
            return fieldProblem('bound-not-numeric', { bound });
        }
        if (typeof field[bound] !== 'number' || !Number.isFinite(field[bound])) {
            return fieldProblem('bound-not-number', { bound });
        }
    }
    if (typeof field.min === 'number' && typeof field.max === 'number' && field.min > field.max) {
        return fieldProblem('min-above-max');
    }
    if (field.defaultFrom !== undefined) {
        if (!(PLUGIN_CONFIG_DEFAULT_FROM as readonly unknown[]).includes(field.defaultFrom)) {
            return fieldProblem('default-from-unknown', { origins: PLUGIN_CONFIG_DEFAULT_FROM.join(', ') });
        }
        if (type !== 'url') {
            return fieldProblem('default-from-not-url');
        }
    }
    if (field.pattern !== undefined) {
        if (type !== 'string') {
            return fieldProblem('pattern-not-string');
        }
        if (typeof field.pattern !== 'string' || field.pattern.length > PATTERN_MAX) {
            return fieldProblem('pattern-too-long', { max: PATTERN_MAX });
        }
        try {
            new RegExp(field.pattern, 'u');
        } catch {
            return fieldProblem('pattern-invalid');
        }
    }
    if (typeof field.default === 'string' && field.default !== '') {
        const problem = configValueProblem(field as unknown as PluginConfigField, field.default);
        if (problem) {
            return fieldProblem('default-does-not-fit', { problem: problem.message }, problem);
        }
    }
    return undefined;
}

/** `pluginConfigFieldProblem`'s English sentence alone, or undefined when the entry is well formed. */
export function pluginConfigFieldError(field: Record<string, unknown>): string | undefined {
    return pluginConfigFieldProblem(field)?.message;
}
