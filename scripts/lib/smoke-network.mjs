/**
 * What the network did to a smoke run's pages (analytics-104): every request
 * that failed, those still open, and the pages that only started after their
 * own reload. A lost request on a changing network is no fault of the app, but
 * one that explains a page that never became usable, so it's told apart from
 * the app's errors and never left out.
 *
 * Lines go to a log others read: an address without its query, and no
 * identifiers in it, never headers, cookies or bodies.
 */

/** The browser's words for a network that changed under it: not the app's doing. */
export const NETWORK_TROUBLE = /net::ERR_NETWORK_CHANGED/;
/** What a page's own check says in the console (packages/client/src/shell/start-check.js). */
export const START_CHECK = '[start-check]';

/** A path to log: ids and tokens in it are left out, a build's file names stay. */
export function loggedPath(url) {
    const { pathname, origin } = new URL(url);
    if (!/^https?:/.test(origin)) {
        return '(not a request)';
    }
    if (/^\/assets\/[\w.-]+$/.test(pathname)) {
        return pathname;
    }
    return pathname
        .split('/')
        .map((part) => (part.length > 15 && /[\dA-Z]/.test(part) ? '…' : part))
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

    constructor(now = Date.now) {
        this.#now = now;
    }

    /** Follows a browser context's requests and its pages' own check, in all its pages and workers. */
    watch(context) {
        context.on('console', (message) => this.#left.has(message.page()) || this.#hear(message.text()));
        context.on('request', (request) => this.#left.has(pageOf(request)) || this.#open.set(request, this.#now()));
        context.on('requestfinished', (request) => this.#open.delete(request));
        context.on('requestfailed', (request) => {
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
