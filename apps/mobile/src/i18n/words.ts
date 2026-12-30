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
    /**
     * A formatter's options for one variable, set by the caller (i18next's `formatParams`): a
     * dataset view's time in the zone its rows are read in, `{ at: { timeZone } }`.
     */
    readonly formats?: Readonly<Record<string, Readonly<Record<string, string>>>>;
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

/**
 * A line put into words, as `useSay` gives it (en-US's in tests): for a view model that sorts or joins
 * what a screen will say, such as a Space's tree by its titles.
 */
export type Say = (line: Line) => string;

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
 * The app's datasets' namespace: a dataset's screen, why a Move was refused, a row's person and file
 * pickers, and a view's list, board, calendar and gallery layouts, the board's Move to sheet, the
 * calendar's ranges and arrows, and a view that opens on the web.
 */
export const DATASETS = 'app.datasets';

/** A dataset view line: `key` in DATASETS. */
export function datasets(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${DATASETS}:${key}` } : { key: `${DATASETS}:${key}`, values };
}

/**
 * The web's table views' namespace (`dataspace.views`): the words a phone's dataset view says as the
 * web's does (Filter, Sort, Group and Fields, Reset, Save for everyone, Save as new view, a view
 * conflict's parts and choices, a layout's name), so each is translated once.
 */
export const DATASPACE_VIEWS = 'dataspace.views';

/** A web table view line: `key` in DATASPACE_VIEWS (`tools.filter`, `draft.reset`). */
export function dataspaceViews(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${DATASPACE_VIEWS}:${key}` } : { key: `${DATASPACE_VIEWS}:${key}`, values };
}

/**
 * The web's field settings' namespace (`dataspace.fields`): the words a phone's Field settings say
 * as the web's do (a kind's name, Currency, Unit, Stored in cents, a date's Date or Date and time,
 * Add option, Save), so each is translated once.
 */
export const DATASPACE_FIELDS = 'dataspace.fields';

/** A web field settings line: `key` in DATASPACE_FIELDS (`kinds.text`, `add-option`). */
export function dataspaceFields(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${DATASPACE_FIELDS}:${key}` } : { key: `${DATASPACE_FIELDS}:${key}`, values };
}

/**
 * The app's dashboards' namespace (CB-452): the Dashboards list, a dashboard's blocks, its settings
 * sheet, and the lines that say why a block or a dashboard shows no figures.
 */
export const DASHBOARDS = 'app.dashboards';

/** A dashboards line: `key` in DASHBOARDS. */
export function dashboards(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${DASHBOARDS}:${key}` } : { key: `${DASHBOARDS}:${key}`, values };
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

/**
 * The app's Rooms namespace: a room's bar (its status, who is here, why it is read-only), its
 * speakers and queued messages, its composer and `@` picker, its menu and Members sheet, an invite's
 * sheet and New room.
 */
export const ROOMS = 'app.rooms';

/** A Rooms line: `key` in ROOMS. */
export function rooms(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${ROOMS}:${key}` } : { key: `${ROOMS}:${key}`, values };
}

/**
 * The app's Approvals namespace: an approval request's card and the bar above a chat's composer, the
 * Inbox's approval rows, the Approvals list and a request's own page.
 */
export const APPROVALS = 'app.approvals';

/** An Approvals line: `key` in APPROVALS. */
export function approvals(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${APPROVALS}:${key}` } : { key: `${APPROVALS}:${key}`, values };
}

/**
 * The web's words for socio access (`settings.shared`): what an access level lets a socio do with an
 * app and for how long (shared's ACCESS_VERB and minutesText in English), Allow, the app's facts and the
 * access card's notes. An approval card says these keys, as the web's does, so the wording is
 * translated once.
 */
export const SOCIO_ACCESS = 'settings.shared';

/** A socio access line: `key` in SOCIO_ACCESS (`access.verb.read`, `access.hours`). */
export function socioAccess(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${SOCIO_ACCESS}:${key}` } : { key: `${SOCIO_ACCESS}:${key}`, values };
}

/**
 * The web's room screen's namespace (`rooms`): the words a phone's room says as the web's does, the
 * message box and its @ list, a message's speaker and who is here (shared's `presenceLine`, which the
 * web keys here), so each is translated once.
 */
export const WEB_ROOMS = 'rooms';

/** A web room line: `key` in WEB_ROOMS (`presence.here`, `composer.label`). */
export function webRooms(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${WEB_ROOMS}:${key}` } : { key: `${WEB_ROOMS}:${key}`, values };
}

/**
 * The web's dashboards namespace (`dashboards`): the words a dashboard's settings on the phone say as
 * the web's ParamBar does (a window's Dates and Last, its count and unit), so the two apps don't drift.
 */
export const WEB_DASHBOARDS = 'dashboards';

/** A web dashboards line: `key` in WEB_DASHBOARDS (`window.dates`, `window.unit.day`). */
export function webDashboards(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${WEB_DASHBOARDS}:${key}` } : { key: `${WEB_DASHBOARDS}:${key}`, values };
}

/** The web's Erden namespace (`erden`): a project's words say what they do on the web. */
export const WEB_ERDEN = 'erden';

/** A web Erden line: `key` in WEB_ERDEN (`list.changed`, `words.properties`). */
export function erden(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${WEB_ERDEN}:${key}` } : { key: `${WEB_ERDEN}:${key}`, values };
}

/** The app's own Erden namespace: what only the phone says of the projects (Edit on the web, Loading…). */
export const ERDEN_PHONE = 'app.erden';

/** A line only the phone's Erden screens say: `key` in ERDEN_PHONE. */
export const erdenPhone = (key: string): Words => ({ key: `${ERDEN_PHONE}:${key}` });

/**
 * The web's dashboard blocks' namespace (`blocks`): which day a balance's past figure was recorded on, or
 * why none was, and what the values that aren't among a field's choices are called.
 */
export const WEB_BLOCKS = 'blocks';

/** A web dashboard block's line: `key` in WEB_BLOCKS (`recorded.on`). */
export function webBlocks(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${WEB_BLOCKS}:${key}` } : { key: `${WEB_BLOCKS}:${key}`, values };
}

/**
 * The web's approval card's namespace (`approvals.card`): "Ada asks to create datasets" (the web's
 * `asksTo`), the decided lines, the auto review's lead-ins and the bar's words a phone's card says too.
 */
export const APPROVAL_CARD = 'approvals.card';

/** A web approval card line: `key` in APPROVAL_CARD (`bar.asks`, `decided.plain`). */
export function approvalCard(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${APPROVAL_CARD}:${key}` } : { key: `${APPROVAL_CARD}:${key}`, values };
}

/** The web's Approvals page's namespace (`approvals`): its description and section titles. */
export const APPROVALS_PAGE = 'approvals';

/** A web Approvals page line: `key` in APPROVALS_PAGE (`description`, `waiting.title`). */
export function approvalsPage(key: string): Words {
    return { key: `${APPROVALS_PAGE}:${key}` };
}

/**
 * The web's coding session card's namespace (`coding.card`): its facts' labels, where the model runs,
 * what the session can do and where its code goes, which a phone's coding approval card says too.
 */
export const CODING_CARD = 'coding.card';

/** A web coding card line: `key` in CODING_CARD (`base`, `model-route`). */
export function codingCard(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${CODING_CARD}:${key}` } : { key: `${CODING_CARD}:${key}`, values };
}

/** The web's room dialogs' namespace (`rooms.dialogs`): New room's and an invite's words the phone says too. */
export const ROOM_DIALOGS = 'rooms.dialogs';

/** A web room dialog line: `key` in ROOM_DIALOGS (`create.title`, `invites.decline`). */
export function roomDialogs(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${ROOM_DIALOGS}:${key}` } : { key: `${ROOM_DIALOGS}:${key}`, values };
}

/** The web's Members panel's namespace (`rooms.members`): its badges, buttons and outcomes, which the phone's Members says too. */
export const ROOM_MEMBERS = 'rooms.members';

/** A web Members line: `key` in ROOM_MEMBERS (`member.invited`, `socio.lead`, `invite.invited`). */
export function roomMembers(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${ROOM_MEMBERS}:${key}` } : { key: `${ROOM_MEMBERS}:${key}`, values };
}

/**
 * The app's Home namespace: Home's tiles, its Socios, Rooms and Recent chats sections, its bar's
 * buttons and ⋯ menu, its Diagnostics button, and New chat (the first run's screen too): the socio
 * picker, the privacy line and the starters' group.
 */
export const HOME = 'app.home';

/** A Home line: `key` in HOME. */
export function home(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${HOME}:${key}` } : { key: `${HOME}:${key}`, values };
}

/** The product's name and the words the app shares with the web (`common`). */
export const COMMON = 'common';

/** A common line: `key` in COMMON (`product`). */
export function common(key: string): Words {
    return { key: `${COMMON}:${key}` };
}

/** The web's socio status words (`shell.dot-state`): Idle, Working, Paused, beside a socio on both. */
export const SOCIO_STATE = 'shell.dot-state';

/** A socio status line: `key` in SOCIO_STATE (`idle`, `working`, `paused`). */
export function socioStateWord(key: string): Words {
    return { key: `${SOCIO_STATE}:${key}` };
}

/**
 * The web's Home page's namespace (`shell.home`): the line for a socio with no instructions, a socio's
 * new-chat button and the scheduled tasks' count, which the phone's Home says as the web's does.
 */
export const WEB_HOME = 'shell.home';

/** A web Home line: `key` in WEB_HOME (`ready`, `new-chat-with`, `counts.tasks`). */
export function webHome(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${WEB_HOME}:${key}` } : { key: `${WEB_HOME}:${key}`, values };
}

/** The web's header's namespace (`shell`): Pause all socios and Resume all socios, which Home's ⋯ says too. */
export const WEB_SHELL = 'shell';

/** A web header line: `key` in WEB_SHELL (`header.pause`). */
export function webShell(key: string): Words {
    return { key: `${WEB_SHELL}:${key}` };
}

/**
 * The web's issue tracker pieces outside the Issues page (`issues.slots`): Report issue, and the Issues
 * card's open count and line, which Home's ⋯ and its Board tile say as the web's do.
 */
export const ISSUE_SLOTS = 'issues.slots';

/** A web issue shortcut line: `key` in ISSUE_SLOTS (`report`, `widget.open`). */
export function issueSlots(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${ISSUE_SLOTS}:${key}` } : { key: `${ISSUE_SLOTS}:${key}`, values };
}

/** The web's message box namespace (`chat.composer`): a new chat's starters, which New chat says too. */
export const WEB_COMPOSER = 'chat.composer';

/** A web message box line: `key` in WEB_COMPOSER (`new.starters.think`). */
export function webComposer(key: string): Words {
    return { key: `${WEB_COMPOSER}:${key}` };
}

/**
 * The app's Pages namespace: a page as the reader shows it (its bar, its blocks, its subpages), a
 * Space's page menus (New page, Move, the cover's, Delete) and what the workspace refused of them, a
 * page's conflict banner and its diff sheet, a page review's card and sheet, and the page editor's
 * own words (its titles, save line, toolbar buttons the web's has not, its paste's and merge's notices).
 */
export const PAGES = 'app.pages';

/** A Pages line: `key` in PAGES. */
export function pages(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${PAGES}:${key}` } : { key: `${PAGES}:${key}`, values };
}

/**
 * The web's page view namespace (`pages`): its folder contents, parent and child pages, the missing
 * page's words, Turn into folder, the cover's and the page chat's, which the phone's reader says too.
 */
export const WEB_PAGES = 'pages';

/** A web page view line: `key` in WEB_PAGES (`folder.contents`, `hierarchy.children`). */
export function webPages(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${WEB_PAGES}:${key}` } : { key: `${WEB_PAGES}:${key}`, values };
}

/** The web's page dialogs' namespace (`pages.dialogs`): Delete's, Move's and New folder's words. */
export const PAGE_DIALOGS = 'pages.dialogs';

/** A web page dialog line: `key` in PAGE_DIALOGS (`delete.title`, `move.none`). */
export function pageDialogs(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${PAGE_DIALOGS}:${key}` } : { key: `${PAGE_DIALOGS}:${key}`, values };
}

/** The web's page review card's namespace (`pages.review`): where a review stands, as the web says it. */
export const PAGE_REVIEW = 'pages.review';

/** A web page review line: `key` in PAGE_REVIEW (`phase.ready.title`, `hint.checking`). */
export function pageReview(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${PAGE_REVIEW}:${key}` } : { key: `${PAGE_REVIEW}:${key}`, values };
}

/**
 * The web's page editor's namespace (`pages.editor`): a dataset view block's title, and the page
 * editor's toolbar buttons, the slash menu's headings and the link prompt's words.
 */
export const PAGE_EDITOR = 'pages.editor';

/** A web page editor line: `key` in PAGE_EDITOR (`view.title`, `toolbar.bold`). */
export function pageEditor(key: string): Words {
    return { key: `${PAGE_EDITOR}:${key}` };
}

/** The web's conversation namespace (`chat`): the strip naming a page chat's page ("Working on …"). */
export const WEB_CHAT = 'chat';

/** A web conversation line: `key` in WEB_CHAT (`page-context`). */
export function webChat(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${WEB_CHAT}:${key}` } : { key: `${WEB_CHAT}:${key}`, values };
}

/**
 * The app's Search namespace: the Search tab's own words (its field, its Recent and Chats sections,
 * the Board, All chats, an issue's and a page's lines) and the empty state of any search that matched
 * nothing (Search, the Board, Schedules, a Space's search): "No results for “…”", Clear search.
 */
export const SEARCH = 'app.search';

/** A Search line: `key` in SEARCH. */
export function search(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${SEARCH}:${key}` } : { key: `${SEARCH}:${key}`, values };
}

/**
 * The web's search palette's namespace (`shell.palette`): its title, its groups' headings, New chat
 * and New chat's search words, which the phone's Search says as the web's ⌘K palette does.
 */
export const WEB_PALETTE = 'shell.palette';

/** A web palette line: `key` in WEB_PALETTE (`title`, `groups.go-to`, `keywords.new-chat`). */
export function webPalette(key: string): Words {
    return { key: `${WEB_PALETTE}:${key}` };
}

/**
 * The web's features' commands and search words (`modules.details`): Add memory and File an issue
 * and the words each is found by, which the phone's Search says and matches as the web's palette does.
 */
export const MODULE_DETAILS = 'modules.details';

/** A web feature command line: `key` in MODULE_DETAILS (`commands.file-issue`, `keywords.add-memory`). */
export function moduleDetails(key: string): Words {
    return { key: `${MODULE_DETAILS}:${key}` };
}

/** The issue tracker's fixed words (`issues.terms`): an issue's status, as the web's badges say it. */
export const ISSUE_TERMS = 'issues.terms';

/** An issue tracker word: `key` in ISSUE_TERMS (`status.in_progress`). */
export function issueTerm(key: string): Words {
    return { key: `${ISSUE_TERMS}:${key}` };
}

/**
 * The app's socio page namespace: a socio's own page (its status line, Start a chat, its Now, Chats,
 * Archived chats, Scheduled and Recent turns sections, their empty lines and rows' times, Show all).
 */
export const SOCIO = 'app.socio';

/** A socio page line: `key` in SOCIO. */
export function socio(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${SOCIO}:${key}` } : { key: `${SOCIO}:${key}`, values };
}

/**
 * The web's socio home page's namespace (`chat.dot-home`): its section titles (Now, Chats, Archived
 * chats, Recent turns), Team and Room, a turn's status and the archived banner, which the phone's
 * socio page says as the web's does.
 */
export const WEB_SOCIO_HOME = 'chat.dot-home';

/** A web socio home line: `key` in WEB_SOCIO_HOME (`columns.now`, `run.failed`, `archived.banner`). */
export function webSocioHome(key: string): Words {
    return { key: `${WEB_SOCIO_HOME}:${key}` };
}

/** The web's socio home Goals and Scheduled panels' namespace (`schedules.plans`): Scheduled and Paused. */
export const SOCIO_PLANS = 'schedules.plans';

/** A web Scheduled panel line: `key` in SOCIO_PLANS (`scheduled.title`, `scheduled.paused`). */
export function socioPlans(key: string): Words {
    return { key: `${SOCIO_PLANS}:${key}` };
}

/**
 * The app's Unsent namespace: the Account sheet's Unsent list and the Unsent page (what each write the
 * workspace refused was, where it went, why it didn't go, what it holds back, Edit and Discard's
 * question).
 */
export const UNSENT = 'app.unsent';

/** An Unsent line: `key` in UNSENT. */
export function unsent(key: string, values?: Words['values']): Words {
    return values === undefined ? { key: `${UNSENT}:${key}` } : { key: `${UNSENT}:${key}`, values };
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
    if (line.formats !== undefined) {
        values.formatParams = line.formats;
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
