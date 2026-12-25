/**
 * A service plugin's notices to one person (`POST /api/plugins/<id>/notify`,
 * docs/PLUGINS.md "Notices"): what the call may hold. The server checks it
 * (`src/server/plugins/notices.ts`); a plugin may vendor this file alone.
 */

/** The manifest permission a plugin asks for to send notices; the admin acknowledges it on install and update. */
export const PLUGIN_NOTIFY_PERMISSION = 'notify';

/**
 * A notice's tag, its own within the plugin: the push's tag, so a browser
 * shows the newer notice of one tag in place of the older (a phone app,
 * where the app does so).
 */
export const PLUGIN_NOTICE_TAG = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,79}$/;
/** A notice's title and message, at most this many characters. */
export const PLUGIN_NOTICE_TITLE_MAX = 80;
export const PLUGIN_NOTICE_MESSAGE_MAX = 200;
/** The page a notice opens: the plugin's own, `/plugins/<id>` and below, at most this long. */
export const PLUGIN_NOTICE_PATH_MAX = 300;
/** Notices one plugin may send in a minute, to everyone; and to one person. */
export const PLUGIN_NOTICES_PER_MINUTE = 60;
export const PLUGIN_NOTICES_PER_PERSON_PER_MINUTE = 10;
/** The body of one call, at most. */
export const PLUGIN_NOTICE_BODY_MAX_BYTES = 4 * 1024;

/** Where a plugin's notices come from, as notifications name it (`PersonNotice.source`). */
export const pluginNoticeSource = (id: string) => `plugin:${id}`;

/** The tag a plugin's notice goes under: its own space, so it never replaces another plugin's or Socio's. */
export const pluginNoticeTag = (id: string, tag: string) => `plugin:${id}:${tag}`;
