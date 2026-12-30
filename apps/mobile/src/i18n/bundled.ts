import type { Dictionary } from '@socio/i18n/keys';

import { LOCALE_FILES } from './locale-files';

// The dictionaries every build carries (docs/I18N.md, Build and delivery): the
// app's namespaces in every shipped locale that has a file for them, so the
// screens before a workspace (Add workspace, sign-in, the lock) and an offline
// launch have their words. en-XA isn't here: it is made from en-US
// (`pseudoDictionary`) when the app shows it. A workspace server's own copy
// of a namespace may replace one of these (server-words.ts).
//
// A namespace joins APP_NAMESPACES (and locale-files.ts's filter) when the app's
// first string moves into it. A locale joins by having a file: locale-files.ts
// finds every one as Metro bundles, so an exported translation needs no change
// here. Which of them the app may show is choice.ts's (`appLocales`).

/**
 * The namespaces the app uses. `common` holds the product's name and the words shared with the
 * web (`@socio/shared`'s, such as DEACTIVATED_KEY); `app.getting-in` the screens before a workspace;
 * `app.settings` Settings and its pages (Notifications, Language, Legal); `app.shell` the frame every
 * screen shares (the tab bar's labels, the workspace drawer); `app.spaces` the Spaces list, a Space and
 * New Space; `app.chat` the Chats list, a chat, its composer, message menus, attachments and traces;
 * `app.datasets` a dataset view's list, board, calendar and gallery layouts, Move to and a view that
 * opens on the web. `app.dashboards` the Dashboards list, a dashboard's blocks and its settings sheet.
 * `app.inbox` what needs the person at the top of Chats and Spaces and Home's room
 * invites; `modules` the features' names, the web's, which More's rows and the feature pages' bars
 * say. `app.rooms` a room's bar, composer, menu, Members, an invite's sheet and New room;
 * `app.approvals` an approval request's card and bar, the Approvals list and a request's page;
 * `settings.shared` the web's socio access words (an access level's verb, how long, Allow, an app's
 * facts) and `coding.card` the web's coding card's,
 * which an approval card says as the web's does; `rooms.dialogs` and `rooms.members` the web's New
 * room, invite and Members words the phone's say too; `rooms`, `approvals.card` and `approvals` the
 * web's room, approval card and Approvals page words the phone says as the web does (who is here,
 * "Ada asks to …", the decided lines), each translated once; `approvals.capabilities` the web's words
 * for what a socio asks to do ("create datasets"), by capability id. `app.home` Home's tiles, sections, bar
 * and ⋯ menu and New chat (the first run); `shell.dot-state`, `shell.home`, `shell`, `issues.slots`
 * and `chat.composer` the web's words Home and New chat say as the web does (a socio's status, its
 * new-chat button, the tasks' count, Pause all socios, Report issue, the Issues card's count, the
 * starters). `app.pages` the page reader, a Space's page menus, a page's conflict, the page review
 * and the page editor; `pages`, `pages.dialogs`, `pages.review`, `pages.editor` and `chat` the web's
 * words those say as the web does (folder contents, Delete's and Move's questions, a review's titles,
 * "Working on …", Saving…, the editor's toolbar).
 * `app.search` the Search tab and the empty state of a search that matched nothing;
 * `shell.palette`, `modules.details` and `issues.terms` the web's palette words Search says as the
 * web's ⌘K palette does (its groups, New chat, Add memory, File an issue and their search words, an
 * issue's status). `app.socio` a socio's page; `chat.dot-home` and `schedules.plans` the web's
 * socio home words it says as the web does (its sections' titles, Team, Room, a turn's status, the
 * archived banner, Scheduled and Paused). `app.unsent` the Unsent list and page. `dashboards` the web's
 * words a dashboard's settings say as the web's ParamBar does (a window's Dates and Last, its count and unit).
 * `blocks` the web's words for a balance's past figures (the day one was recorded, or why none was).
 * `dataspace.views` and `errors.dataspace` the web's words a dataset view says as the web's does (its
 * stamps being prepared after an upgrade, or refused for lack of disk space); `dataspace.fields` the
 * web's words Field settings say as the web's do (a kind's name, Currency, Unit, Add option).
 * `issues.detail` and `issues.form` the web's issue words an issue's admin actions say as the web does
 * (Apply, Ignore, Delete issue and its question, a file's "Delete <name>", what came of each).
 * `spaces.settings` and `spaces.memory` the web's Space settings and memory words a Space's Settings
 * tab and its memory's Approve and Reject say as the web does (its name, who sees it, its people and
 * their roles); `errors.spaces` and `errors.memory` the web's words for those refusals' codes.
 * `settings.devices`, `settings.account` and `settings` the web's Devices card, Sessions card and
 * sign-in providers' words My devices says as the web does (a device's line, Sign out and erase,
 * Sign out everywhere, "Google (app)"). `settings.people`, `settings.person` and
 * `settings.person-dialogs` the web's People words an admin's People says as the web does (a person's
 * state and role, Invite people, a password link, the sign-in link, Deactivate's preview and
 * Reactivate); `errors.auth` and `errors.access` the web's words for those refusals' codes.
 * `app.media` Media's uploads and the notices of its changes; `media`, `media.dialogs` and
 * `errors.media` the web's Media words the phone says as the web does (New folder, Upload, Delete's
 * questions, what came of each) and the web's words for its refusals' codes.
 * `chat.tools` the web's words for what each step of a socio's turn did ("Searched the web", "for
 * “export”"), which a chat's trace and a run's steps say as the web's trace does.
 * `app.erden` what only the phone says of Erden projects; `erden` the web's words for them, which the list and a
 * project's words say as the web does, and `errors.erden` the web's words for its refusals' codes.
 */
export const APP_NAMESPACES = [
    'common',
    'app.getting-in',
    'app.settings',
    'app.shell',
    'app.spaces',
    'app.chat',
    'app.datasets',
    'app.dashboards',
    'app.inbox',
    'modules',
    'app.rooms',
    'app.approvals',
    'rooms',
    'approvals.card',
    'approvals.capabilities',
    'approvals',
    'settings.shared',
    'coding.card',
    'rooms.dialogs',
    'rooms.members',
    'app.home',
    'shell.dot-state',
    'shell.home',
    'shell',
    'issues.slots',
    'chat.composer',
    'app.pages',
    'pages',
    'pages.dialogs',
    'pages.review',
    'pages.editor',
    'chat',
    'app.search',
    'shell.palette',
    'modules.details',
    'issues.terms',
    'app.socio',
    'chat.dot-home',
    'schedules.plans',
    'app.unsent',
    'dashboards',
    'blocks',
    'dataspace.views',
    'dataspace.fields',
    'errors.dataspace',
    'issues.detail',
    'issues.form',
    'spaces.settings',
    'spaces.memory',
    'errors.spaces',
    'errors.memory',
    'settings.devices',
    'settings.account',
    'settings',
    'settings.people',
    'settings.person',
    'settings.person-dialogs',
    'errors.auth',
    'errors.access',
    'app.media',
    'media',
    'media.dialogs',
    'errors.media',
    'chat.tools',
    'app.erden',
    'erden',
    'errors.erden',
] as const;

export type AppNamespace = (typeof APP_NAMESPACES)[number];

/** What a bundle holds: its files by `./<locale>/<namespace>.json`, as Metro's require.context gives them. */
export interface LocaleFiles {
    keys(): string[];
    (key: string): unknown;
}

/** `BUNDLED[locale][ns]` from the files: a file of a namespace the app doesn't use is left out. */
export function bundledFrom(
    files: LocaleFiles,
    namespaces: readonly string[] = APP_NAMESPACES,
): Record<string, Partial<Record<AppNamespace, Dictionary>>> {
    const bundled: Record<string, Partial<Record<AppNamespace, Dictionary>>> = {};
    for (const key of [...files.keys()].sort()) {
        const match = /^\.\/([A-Za-z0-9-]+)\/(.+)\.json$/.exec(key);
        if (match === null || !namespaces.includes(match[2]!)) {
            continue;
        }
        const [, locale, ns] = match as unknown as [string, string, AppNamespace];
        const file = files(key) as { default?: unknown } | Dictionary;
        // Metro gives a JSON file's object itself; an ES module interop would wrap it in `default`.
        const dictionary = ('default' in file && typeof file.default === 'object' ? file.default : file) as Dictionary;
        bundled[locale] = { ...bundled[locale], [ns]: dictionary };
    }
    return bundled;
}

/** `BUNDLED[locale][ns]`: the shipped files, en-US complete, the others as sparse as their files are. */
export const BUNDLED: Readonly<Record<string, Readonly<Partial<Record<AppNamespace, Dictionary>>>>> =
    bundledFrom(LOCALE_FILES);
