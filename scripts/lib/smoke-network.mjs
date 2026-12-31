/**
 * What the network did to a smoke run's pages (analytics-104): every request
 * that failed, those still open, and the pages that only started after their
 * own reload. A lost request on a changing network is no fault of the app, but
 * one that explains a page that never became usable, so it's told apart from
 * the app's errors and never left out.
 *
 * Lines go to a log others read: an address without its query, with only the
 * route words listed here, never headers, cookies or bodies.
 */

/** The browser's words for a network that changed under it: not the app's doing. */
export const NETWORK_TROUBLE = /net::ERR_NETWORK_CHANGED/;
/** What a page's own check says in the console (packages/client/src/shell/start-check.js). */
export const START_CHECK = '[start-check]';

/** The parts of a path that may be logged: words of the app's own routes. Any other part becomes "…". */
const ROUTE_WORDS = new Set(
    `accounts activity admin agents api app apps approvals auth chat-skills chats coding computers connect
    connections containers content conversation conversations copilotkit dashboards data datasets device docs dots
    erden events explain files flags folders gateway health healthz history i18n icons inference issues items jobs
    learning login logout manifest.json manifest.webmanifest me media memories messages metrics models notifications
    operations operator pages people ping plugins preferences profile projects query releases reset-password rooms
    rows runs schedules search session sessions set-password settings shared sign-in sign-in-link skills socio
    socios spaces state stream sw.js tables tasks theme-init.js threads topics uploads v1 views voice workload
    workspace`.split(/\s+/),
);

/** A path to log: the app's route words and a build's file names; ids, names and tokens are left out. */
export function loggedPath(url) {
    const { pathname, origin } = new URL(url);
    if (!/^https?:/.test(origin)) {
        return '(not a request)';
    }
    if (/^\/assets\/[\w.-]+\.(js|css|woff2)$/.test(pathname)) {
        return pathname;
    }
    return pathname
        .split('/')
        .map((part) => (!part || ROUTE_WORDS.has(part) ? part : '…'))
        .join('/');
}

/** The page a request belongs to; none for a service worker's. */
function pageOf(request) {
    try {
        return request.frame().page();
    } catch {
        return undefined;
    }
}

export class SmokeNetwork {
    #open = new Map();
    #left = new Set();
    #failed = [];
    #restarts = [];
    #now;
    #stopped = false;

    constructor(now = Date.now) {
        this.#now = () => this.#stopped || now();
    }

    /** Ends the log, before the browser closes: what closing it and cleaning up do is not the run's. */
    stop() {
        this.#stopped ||= this.#now();
    }

    /** Follows a browser context's requests and its pages' own check, in all its pages and workers. */
    watch(context) {
        const on = (name, heard) => context.on(name, (event) => this.#stopped || heard(event));
        on('console', (message) => this.#left.has(message.page()) || this.#hear(message.text()));
        on('request', (request) => this.#left.has(pageOf(request)) || this.#open.set(request, this.#now()));
        on('requestfinished', (request) => this.#open.delete(request));
        on('requestfailed', (request) => {
            if (!this.#open.has(request)) {
                return;
            }
            this.#failed.push(this.#entry(request, request.failure()?.errorText ?? 'failed'));
            this.#open.delete(request);
        });
    }

    /** Leaves a page out whose files a step blocks itself. */
    leave(page) {
        this.#left.add(page);
    }

    #hear(text) {
        if (text.startsWith(START_CHECK)) {
            this.#restarts.push(`${new Date(this.#now()).toISOString()} ${text.slice(START_CHECK.length + 1, 200)}`);
        }
    }

    /** Requests the network lost, not the app or the page (which cancels some itself). */
    get trouble() {
        return this.#failed.filter(({ reason }) => NETWORK_TROUBLE.test(reason));
    }

    /** Pages that didn't start by themselves. */
    get restarts() {
        return [...this.#restarts];
    }

    /** The report: always what the network lost; after a failure (`all`) every failed and open request. */
    lines(all) {
        const told = (list) => list.map(({ text }) => `  ${text}`);
        const open = [...this.#open.keys()].map((request) => this.#entry(request, 'no answer yet'));
        const trouble = this.trouble;
        return [
            ...(trouble.length ? [`network failures, not the app's: ${trouble.length}`] : []),
            ...(all ? [] : told(trouble)),
            ...(this.#restarts.length ? [`pages that did not start by themselves: ${this.#restarts.length}`] : []),
            ...this.#restarts.map((line) => `  ${line}`),
            ...(all ? [`failed requests: ${this.#failed.length}`, ...told(this.#failed)] : []),
            ...(all ? [`requests still open: ${open.length}`, ...told(open)] : []),
        ];
    }

    #entry(request, reason) {
        const from = this.#open.get(request);
        const took = this.#now() - from;
        const text = `${new Date(from).toISOString()} ${request.method()} ${loggedPath(request.url())} (${request.resourceType()}): ${reason} after ${took} ms`;
        return { reason, text };
    }
}
