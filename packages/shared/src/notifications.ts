/**
 * Notifications from Dots (CB-114): a Dot calls `notify_user` for the
 * person it works for, and the server sends it to the channels that person
 * turned on (Web Push, Telegram, later others), unless they are using the
 * brain right now (presence).
 */

/** What a channel shows: the Dot's message, or only "<Dot> needs you". */
export const NOTIFICATION_CONTENT = ['message', 'private'] as const;
export type NotificationContent = (typeof NOTIFICATION_CONTENT)[number];

/** One person's choice for one channel. */
export interface ChannelPreference {
    enabled: boolean;
    content: NotificationContent;
}

/** By channel id (`push`, `telegram`); a channel not listed has its default. */
export type NotificationPreferences = Record<string, ChannelPreference>;

/**
 * Push is on once a device is added (adding one is the choice); Telegram
 * is off until switched on: Telegram keeps bot messages readable. A new
 * channel is off until its person turns it on.
 */
export const DEFAULT_CHANNEL_PREFERENCES: Readonly<Record<string, ChannelPreference>> = {
    push: { enabled: true, content: 'message' },
    telegram: { enabled: false, content: 'message' },
};
export const channelPreference = (
    preferences: NotificationPreferences | undefined,
    channel: string,
): ChannelPreference =>
    preferences?.[channel] ??
    DEFAULT_CHANNEL_PREFERENCES[channel] ?? {
        enabled: false,
        content: 'message',
    };

/** A place one channel reaches: a browser for push, the linked account for Telegram. */
export interface NotificationTarget {
    id: string;
    label: string;
    createdAt?: number;
    /**
     * Set when `label` is the server's own words rather than a name (a
     * Telegram account without a username): the client shows its words for
     * the code, and `label` where it has none.
     */
    labelCode?: NotificationTargetLabelCode;
    /**
     * The app it belongs to, when not Socio's own (a push subscription the
     * Factory app made: `factory`). It gets only that plugin's notices
     * (source `plugin:<app>`), and those skip the person's other targets on
     * the channel while they have one (`targetsFor`, server notifications).
     */
    app?: string;
}

/** A push subscription's `app`: a plugin's id, the app its notices go to. */
export const NOTIFICATION_TARGET_APP = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** `NotificationTarget.labelCode`: a target the server names in its own words. */
export const NOTIFICATION_TARGET_LABEL_CODES = ['telegram.unnamed'] as const;
export type NotificationTargetLabelCode = (typeof NOTIFICATION_TARGET_LABEL_CODES)[number];

/** `NotificationChannelView.noteCode`: why a channel reaches nowhere, by code. */
export const NOTIFICATION_NOTE_CODES = ['push.no_devices', 'telegram.not_linked', 'telegram.offline'] as const;
export type NotificationNoteCode = (typeof NOTIFICATION_NOTE_CODES)[number];

/** `GET /api/notifications/channels`: what Account → Notifications shows. */
export interface NotificationChannelView {
    id: string;
    label: string;
    enabled: boolean;
    content: NotificationContent;
    targets: NotificationTarget[];
    /** Why it reaches nowhere yet (no device, Telegram not linked), in English. */
    note?: string;
    /**
     * `note`'s code, for a client to show its own words for it; `note`
     * stays for a client that doesn't know the code (and older clients).
     */
    noteCode?: NotificationNoteCode;
}

/**
 * Words a notice is written in, by key and variables, for the server to
 * write in each reader's language: when it sends, or when it is shown
 * later (a stored in-app notice, an outbox row). Plain JSON, so it can be
 * stored. A variable that is itself `NoticeWords` is written first, in the
 * same language (a status name, a sentence inside another); so is each
 * `NoticeWords` item of a list, before the list is joined in that language
 * (`{{jobs, list}}`; socio-157). `K` is the key's type: the server narrows
 * it to the keys its dictionaries have.
 */
export interface NoticeWords<K extends string = string> {
    readonly key: K;
    readonly values?: Readonly<Record<string, NoticeWordsValue<K>>>;
}
export type NoticeWordsValue<K extends string = string> =
    | string
    | number
    | readonly (string | NoticeWords<K>)[]
    | NoticeWords<K>;

/** A notice's title and message as `NoticeWords`. */
export interface AppNoticeWords<K extends string = string> {
    readonly title: NoticeWords<K>;
    readonly message: NoticeWords<K>;
}

/**
 * What the service worker gets (encrypted end to end). `kind` lets richer
 * notifications come later: the worker shows kinds it knows, and any
 * other as this generic one.
 */
export interface PushPayload {
    kind: 'message';
    title: string;
    body: string;
    /** A path in the brain, opened on a click. */
    link: string;
    icon?: string;
    image?: string;
    /** Notifications with one tag replace each other (one per chat). */
    tag?: string;
}

/** A notification shown in the app instead, while its person is using it. */
export interface InAppNotice {
    id: string;
    title: string;
    body: string;
    link: string;
    createdAt: number;
}

/** What `notify_user` tells the Dot. */
export type NotifyOutcome = 'sent' | 'present' | 'shown_in_app' | 'unreachable' | 'rate_limited';

/**
 * The header each tab's `/api/state` poll carries while the person is
 * using it (visible, focused, input in the last minute): the path shown.
 */
export const PRESENCE_HEADER = 'X-CB-Presence';
/** `POST` with `sendBeacon` when a tab is hidden or closed. */
export const PRESENCE_AWAY_PATH = '/api/notifications/away';
/** Input counts as using the brain for this long. */
export const PRESENCE_INPUT_MS = 60_000;

/** `notify_user`'s limits per day: per Dot and person, and per person. */
export interface NotificationDailyLimits {
    perDot: number;
    perUser: number;
}
export const DEFAULT_NOTIFICATION_LIMITS: NotificationDailyLimits = {
    perDot: 20,
    perUser: 40,
};

export const NOTIFY_LIMITS = {
    message: 500,
    title: 80,
    link: 500,
    imageBytes: 1024 * 1024,
};
