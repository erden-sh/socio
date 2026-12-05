// A line a copy table or a view model chooses, put into words by a screen: an i18n key (with its
// namespace) and its values, never the words themselves. Copy tables map codes to keys, as they
// mapped codes to English before, so the never-show-the-server's-text rule holds as it did: a
// Words names only the app's own strings. The screen says it with the hook's `t` at each render
// (`useSay`, use-t.ts), so it follows a language change. No React Native: tests run it under Node.

/**
 * A value of a line: a name or number as it is, another line said first (`{{time}}` from a key), or
 * a list of either for a `list` formatter (`{{targets, list}}`), each item said first.
 */
export type WordValue = string | number | Words | readonly (string | Words)[];

export interface Words {
    /** `ns:key`. */
    readonly key: string;
    /** Its variables, and i18next's `count` (plurals) and `context`. */
    readonly values?: Readonly<Record<string, WordValue>>;
}

/** The app's getting-in screens' namespace (Add workspace, sign-in, Add a device, an invite). */
export const GETTING_IN = 'app.getting-in';

/** A getting-in line: `key` in GETTING_IN. */
export function gettingIn(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${GETTING_IN}:${key}` } : { key: `${GETTING_IN}:${key}`, values };
}

/** The app's Settings surface's namespace (Settings, its Notifications, Language and Legal). */
export const SETTINGS = 'app.settings';

/** A Settings line: `key` in SETTINGS. */
export function settings(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${SETTINGS}:${key}` } : { key: `${SETTINGS}:${key}`, values };
}

/**
 * What a row shows where its words may be data: a name or title as it is (a string), or a line of the
 * app's own (an untitled page's "Untitled page"). A screen says either with `useSay`.
 */
export type Line = string | Words;

/** The app's Spaces surface's namespace (the Spaces list, a Space's library, Memory and Radar, New Space). */
export const SPACES = 'app.spaces';

/** A Spaces line: `key` in SPACES. */
export function spaces(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${SPACES}:${key}` } : { key: `${SPACES}:${key}`, values };
}

/** The app's frame, on every screen: the tab bar's labels and the workspace drawer. */
export const SHELL = 'app.shell';

/** A frame line: `key` in SHELL. */
export function shell(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${SHELL}:${key}` } : { key: `${SHELL}:${key}`, values };
}

/**
 * The app's Chat surface's namespace: the Chats list, a chat's screen, its composer, message menus,
 * attachments, turn traces and their failure lines.
 */
export const CHAT = 'app.chat';

/** A Chat line: `key` in CHAT. */
export function chat(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${CHAT}:${key}` } : { key: `${CHAT}:${key}`, values };
}

/**
 * The app's dataset views' namespace: a view's list, board, calendar and gallery layouts, the board's
 * Move to sheet, the calendar's ranges and arrows, and a view that opens on the web.
 */
export const DATASETS = 'app.datasets';

/** A dataset view line: `key` in DATASETS. */
export function datasets(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${DATASETS}:${key}` } : { key: `${DATASETS}:${key}`, values };
}

/**
 * The app's attention namespace: what needs the person, at the top of Chats (the Inbox's sections:
 * notices, room invites, rooms with unread, notifications off, See all approvals), at the top of the
 * Spaces list (the pages changed elsewhere) and the room invites over Home's Rooms.
 */
export const INBOX = 'app.inbox';

/** An attention line: `key` in INBOX. */
export function inbox(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${INBOX}:${key}` } : { key: `${INBOX}:${key}`, values };
}

/**
 * The web's names of the features (`modules`: Approvals, Scheduled & activity, Settings & setup...),
 * shared with the web's sidebar so a feature is called one thing on both.
 */
export const MODULE_NAMES = 'modules';

/** A feature's name: `key` in MODULE_NAMES (`title.approvals`, `nav.activity`, `member-title.learning`). */
export function moduleName(key: string): Words {
    return { key: `${MODULE_NAMES}:${key}` };
}

/** A `t`, as the hook gives it (or an instance's, in tests). */
export type Translate = (key: string, options?: Record<string, unknown>) => string;

/** A value as i18next takes it: a nested line said, a list's items said, a name or number as it is. */
function valueOf(t: Translate, value: WordValue): unknown {
    if (typeof value !== 'object' || value === null) {
        return value;
    }
    if (Array.isArray(value)) {
        return (value as readonly (string | Words)[]).map((item) => (typeof item === 'string' ? item : say(t, item)));
    }
    return say(t, value as Words);
}

/** `line` in words, through `t`: nested lines first. */
export function say(t: Translate, line: Words): string {
    if (line.values === undefined) {
        return t(line.key);
    }
    const values: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(line.values)) {
        values[name] = valueOf(t, value);
    }
    return t(line.key, values);
}

/**
 * A wait, as a line's context and count: `seconds` under a minute, else whole `minutes`; no
 * context (the key's own words, such as "a minute") when the server didn't say.
 */
export function waitValues(seconds: number | null): Words['values'] {
    if (seconds === null || !Number.isFinite(seconds) || seconds < 0) {
        return undefined;
    }
    const whole = Math.max(1, Math.ceil(seconds));
    return whole < 60 ? { context: 'seconds', count: whole } : { context: 'minutes', count: Math.ceil(whole / 60) };
}
