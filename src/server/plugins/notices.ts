/**
 * A service plugin's notices to one person (`POST /api/plugins/<id>/notify`,
 * docs/PLUGINS.md "Notices"): checked here, then sent through notifications'
 * `notifyPerson` with source `plugin:<id>`, bound by composition
 * (`composition/plugins.ts`).
 *
 * - **Who may send.** An installed, enabled service plugin whose manifest
 *   has the `notify` permission (the admin acknowledged it), for its own id
 *   only; the route checks the identity token and proof.
 * - **To whom.** One person, by an id the plugin was given for them: its
 *   opaque person id (`x-cb-user`), or the `x-cb-person` id when it has
 *   `person:read`. Only someone who can sign in now and may use the plugin
 *   is found; any other id is refused the same way, so a call can't tell
 *   whether an id is someone's.
 * - **What.** A title and a message, plain one-line labels: an email
 *   address is refused, so no notice carries one. The page it opens is the
 *   plugin's own. Its tag goes under the plugin's own space
 *   (`plugin:<id>:<tag>`), never another's: it is the push's tag (and Web
 *   Push topic), so a browser shows the newer of one tag in place of the
 *   older, as it does Socio's own; a phone app replaces by tag only where
 *   the app does (the Factory app, for its plugin's). `replaces` sends it
 *   whatever the person is doing, never as a toast (as an approval's
 *   settled push does, #256).
 * - **How often.** At most `PLUGIN_NOTICES_PER_MINUTE` a minute per plugin
 *   and `PLUGIN_NOTICES_PER_PERSON_PER_MINUTE` per person, on this process.
 */
import {
    PLUGIN_NOTICE_MESSAGE_MAX,
    PLUGIN_NOTICE_PATH_MAX,
    PLUGIN_NOTICE_TAG,
    PLUGIN_NOTICE_TITLE_MAX,
    PLUGIN_NOTICES_PER_MINUTE,
    PLUGIN_NOTICES_PER_PERSON_PER_MINUTE,
    PLUGIN_NOTIFY_PERMISSION,
    pluginNoticeSource,
    pluginNoticeTag,
} from '@socio/shared/plugins/plugin-notices';
import { PLUGIN_PERSON_PERMISSION } from '@socio/shared/plugins/plugins';

const MINUTE = 60_000;
/** An email address anywhere in the text. */
const EMAIL = /[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/;
/** A control character (a line break included): a notice is one line. */
// oxlint-disable-next-line no-control-regex -- the point is to find them
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** A notice as the route read it, before it is checked. */
export interface PluginNoticeInput {
    person?: unknown;
    tag?: unknown;
    title?: unknown;
    message?: unknown;
    path?: unknown;
    replaces?: unknown;
}

/** What `notifyPerson` gets: notifications' `PersonNotice`, the fields a plugin's notice sets. */
export interface PluginPersonNotice {
    userId: string;
    source: string;
    trigger: 'plugin_notice';
    causeId: string;
    from: string;
    title: string;
    message: string;
    path: string;
    tag: string;
    titleOnly: true;
    replaces?: true;
    hideText?: true;
}

export type PluginNoticeResult =
    | { ok: true; sent: boolean }
    | {
          ok: false;
          status: 400 | 403 | 404 | 429 | 503;
          code: string;
          error: string;
          params?: Record<string, number>;
          retryAfterSeconds?: number;
      };

export interface PluginNoticesHost {
    /** The installed plugin as the database has it now: enabled, mode, permissions and name. */
    plugin: (
        id: string,
    ) => { enabled: boolean; mode: string; permissions: readonly string[]; name: string } | undefined;
    /** The people who can sign in now and may use this plugin, with the ids the plugin was given for them. */
    people: (id: string) => readonly { userId: string; opaque: string; seed: string }[];
    log: (line: string) => void;
}

export class PluginNotices {
    private send?: (notice: PluginPersonNotice) => Promise<{ reached: boolean }>;
    private textShown: () => boolean = () => true;
    /** Each plugin's notices in the last minute, and each person's of it, on this process. */
    private recent = new Map<string, number[]>();

    constructor(
        private host: PluginNoticesHost,
        private now: () => number = Date.now,
    ) {}

    /**
     * Notifications' `notifyPerson`, bound once the platform has it, and
     * whether the workspace lets notifications show their text (its app
     * policy's `notificationText`), read at each send.
     */
    useNotifier(send: (notice: PluginPersonNotice) => Promise<{ reached: boolean }>, textShown: () => boolean) {
        this.send = send;
        this.textShown = textShown;
    }

    /** One call from plugin `id`'s own service (the route checked its identity). */
    async notify(id: string, input: PluginNoticeInput): Promise<PluginNoticeResult> {
        const row = this.host.plugin(id);
        if (!row?.enabled || row.mode !== 'service' || !row.permissions.includes(PLUGIN_NOTIFY_PERMISSION)) {
            return {
                ok: false,
                status: 403,
                code: 'plugins.notify_not_allowed',
                error: `This plugin may not send notices: its manifest needs the ${PLUGIN_NOTIFY_PERMISSION} permission, installed and enabled.`,
            };
        }
        if (!this.send) {
            return { ok: false, status: 503, code: 'plugins.notify_not_ready', error: 'Notices aren’t set up yet.' };
        }
        const checked = checkNotice(id, input);
        if ('error' in checked) {
            return { ok: false, status: 400, code: 'plugins.notice_invalid', error: checked.error };
        }
        const viaSeed = row.permissions.includes(PLUGIN_PERSON_PERMISSION);
        const person = this.host
            .people(id)
            .find((p) => p.opaque === checked.person || (viaSeed && p.seed === checked.person));
        if (!person) {
            return {
                ok: false,
                status: 404,
                code: 'plugins.notice_no_person',
                error: 'Nobody who may use this plugin has that id.',
            };
        }
        const now = this.now();
        // Both limits are checked before either counts, so a refused notice takes nothing from anyone's.
        const keys = [
            [id, PLUGIN_NOTICES_PER_MINUTE],
            [`${id}\u0000${person.userId}`, PLUGIN_NOTICES_PER_PERSON_PER_MINUTE],
        ] as const;
        const limited = keys.map(([key, max]) => this.wait(key, now, max)).find((wait) => wait !== undefined);
        if (!limited) {
            for (const [key] of keys) {
                this.count(key, now);
            }
        }
        if (limited) {
            return {
                ok: false,
                status: 429,
                code: 'plugins.notices_limited',
                error: `Too many notices: at most ${PLUGIN_NOTICES_PER_MINUTE} a minute, ${PLUGIN_NOTICES_PER_PERSON_PER_MINUTE} to one person.`,
                params: { max: PLUGIN_NOTICES_PER_MINUTE, perPerson: PLUGIN_NOTICES_PER_PERSON_PER_MINUTE },
                retryAfterSeconds: limited.retryAfterSeconds,
            };
        }
        const tag = pluginNoticeTag(id, checked.tag);
        const { reached } = await this.send({
            userId: person.userId,
            source: pluginNoticeSource(id),
            trigger: 'plugin_notice',
            causeId: tag,
            from: row.name || id,
            title: checked.title,
            message: checked.message,
            path: checked.path,
            tag,
            titleOnly: true,
            ...(checked.replaces ? { replaces: true as const } : {}),
            ...(this.textShown() ? {} : { hideText: true as const }),
        });
        // An event name and the plugin, never the person or the text.
        this.host.log(`Plugins: ${id} sent a notice${reached ? '' : ' that reached no device'}.`);
        return { ok: true, sent: reached };
    }

    /** Whether `key` has had `max` notices this minute: when to try again, else nothing. */
    private wait(key: string, now: number, max: number): { retryAfterSeconds: number } | undefined {
        const within = (this.recent.get(key) ?? []).filter((at) => now - at < MINUTE);
        this.recent.set(key, within);
        return within.length >= max
            ? { retryAfterSeconds: Math.max(1, Math.ceil((within[0]! + MINUTE - now) / 1000)) }
            : undefined;
    }

    /** Counts one notice sent against `key`'s minute. */
    private count(key: string, now: number) {
        const within = this.recent.get(key) ?? [];
        within.push(now);
        this.recent.set(key, within);
        // Keys of a quiet minute go, so the map holds only who sent lately.
        if (this.recent.size > 1000) {
            for (const [k, times] of this.recent) {
                if (!times.some((at) => now - at < MINUTE)) {
                    this.recent.delete(k);
                }
            }
        }
    }
}

/** A notice's fields checked; an error is a sentence for the plugin's developer. */
export function checkNotice(
    id: string,
    input: PluginNoticeInput,
):
    | { person: string; tag: string; title: string; message: string; path: string; replaces: boolean }
    | { error: string } {
    const { person, tag, title, message, path, replaces } = input;
    if (typeof person !== 'string' || !person || person.length > 200) {
        return { error: '`person` is the id the plugin was given for that person.' };
    }
    if (typeof tag !== 'string' || !PLUGIN_NOTICE_TAG.test(tag)) {
        return {
            error: '`tag` is 1 to 80 letters, digits, periods, colons, underscores and dashes, starting with a letter or digit.',
        };
    }
    for (const [name, value, max] of [
        ['title', title, PLUGIN_NOTICE_TITLE_MAX],
        ['message', message ?? '', PLUGIN_NOTICE_MESSAGE_MAX],
    ] as const) {
        if (typeof value !== 'string' || value.length > max || (name === 'title' && !value.trim())) {
            return {
                error: `\`${name}\` is text of at most ${max} characters${name === 'title' ? ', not empty' : ''}.`,
            };
        }
        if (CONTROL.test(value)) {
            return { error: `\`${name}\` is one line, without control characters.` };
        }
        if (EMAIL.test(value)) {
            return {
                error: `\`${name}\` holds an email address: a notice says what happened, with labels, never who someone is.`,
            };
        }
    }
    const own = `/plugins/${encodeURIComponent(id)}`;
    const page = path === undefined ? own : path;
    if (
        typeof page !== 'string' ||
        page.length > PLUGIN_NOTICE_PATH_MAX ||
        CONTROL.test(page) ||
        page.includes('\\') ||
        /%2e|%2f|%5c/i.test(page) ||
        page
            .split(/[?#]/, 1)[0]!
            .split('/')
            .some((part) => part === '..' || part === '.') ||
        !(page === own || page.startsWith(`${own}/`) || page.startsWith(`${own}?`) || page.startsWith(`${own}#`))
    ) {
        return { error: `\`path\` is the plugin's own page, ${own} or below it.` };
    }
    if (replaces !== undefined && typeof replaces !== 'boolean') {
        return { error: '`replaces` is true or false.' };
    }
    return {
        person,
        tag,
        title: (title as string).trim(),
        message: ((message as string | undefined) ?? '').trim(),
        path: page,
        replaces: replaces === true,
    };
}
