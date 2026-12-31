/**
 * `__Host-` names for Better Auth's cookies over https.
 *
 * Better Auth names its secure cookies `__Secure-cb.<name>` and can't use
 * the `__Host-` prefix. A `__Secure-` cookie may carry a Domain, so a page
 * on any subdomain of the app's host (a mini app on
 * `x.brain.example`) could set `__Secure-cb.session_token` (or
 * `cb.session_token`) with `Domain=brain.example` and the browser would
 * send it to the app: cookie tossing (a session swap, a login CSRF). A
 * `__Host-` cookie is host-only by rule (Secure, Path=/, no Domain), so
 * nothing on another host can set one the app would receive.
 *
 * So over https the provider renames every `__Secure-cb.*` cookie Better
 * Auth sets to `__Host-cb.*`, and builds the Cookie header Better Auth sees
 * from the `__Host-cb.*` cookies alone (renamed back), dropping any
 * `__Secure-cb.*` or `cb.*` cookie the browser sent. Over http (local
 * development) both directions are left as they are.
 */
const SECURE = '__Secure-';
const HOST = '__Host-';

export class HostCookies {
    private warned = new Set<string>();

    /**
     * @param secure Better Auth's `useSecureCookies` (an https APP_ORIGIN).
     * @param prefix Better Auth's `cookiePrefix`.
     */
    constructor(
        readonly secure: boolean,
        private prefix = 'cb',
        private warn: (message: string) => void = console.warn,
        /** What `session_here` says for a session cookie's value; undefined for none. */
        private nameSession: (value: string) => string | undefined = () => undefined,
    ) {}

    /** The session cookie's name in the browser. */
    get sessionCookie() {
        return `${this.secure ? HOST : ''}${this.prefix}.session_token`;
    }

    /** Whether the request carries a session cookie Better Auth would read. */
    hasSession(headers: Headers) {
        return cookiePairs(headers.get('cookie')).some(([name]) => name === this.sessionCookie);
    }

    /** Whether the browser sent Better Auth's cookie `name` (`dont_remember`), under its browser name. */
    hasCookie(headers: Headers, name: string) {
        const full = `${this.secure ? HOST : ''}${this.prefix}.${name}`;
        return cookiePairs(headers.get('cookie')).some(([key]) => key === full);
    }

    /** The session cookie's value as the browser sent it, if it did. */
    sessionValue(headers: Headers): string | undefined {
        return cookiePairs(headers.get('cookie')).find(([name]) => name === this.sessionCookie)?.[1];
    }

    /** A cookie's value (`session_token`, `session_here`) in headers that went through `incoming`. */
    receivedValue(headers: Headers, name: string): string | undefined {
        const received = `${this.secure ? SECURE : ''}${this.prefix}.${name}`;
        return cookiePairs(headers.get('cookie')).find(([key]) => key === received)?.[1];
    }

    /** Whether the browser sent exactly this value for the cookie `session_here`. */
    hasHere(headers: Headers, value: string) {
        const name = `${this.secure ? HOST : ''}${this.prefix}.session_here`;
        return cookiePairs(headers.get('cookie')).some(([key, sent]) => key === name && sent === value);
    }

    /**
     * Names the browser's session beside its cookie: `value` is no credential.
     * `SameSite=Lax`, so it comes along where the session cookie (Strict)
     * stays behind: on a provider's return and on a link in an email.
     */
    hereSetCookie(value: string, maxAgeSeconds?: number): string {
        return [
            `${this.secure ? HOST : ''}${this.prefix}.session_here=${value}`,
            // None, like a session cookie without "remember me": until the browser closes.
            ...(maxAgeSeconds === undefined ? [] : [`Max-Age=${maxAgeSeconds}`]),
            'Path=/',
            'HttpOnly',
            ...(this.secure ? ['Secure'] : []),
            'SameSite=Lax',
        ].join('; ');
    }

    /**
     * The session cookie again, with this value and life, as Better Auth sets
     * it (HttpOnly, SameSite=Strict, Path=/, Secure over https), under the
     * browser's name: a device session's renewal (CB-352).
     */
    sessionSetCookie(value: string, maxAgeSeconds: number): string {
        return [
            `${this.sessionCookie}=${value}`,
            `Max-Age=${maxAgeSeconds}`,
            'Path=/',
            'HttpOnly',
            ...(this.secure ? ['Secure'] : []),
            'SameSite=Strict',
        ].join('; ');
    }

    /**
     * The request headers Better Auth sees. Over https: only `__Host-cb.*`
     * cookies, as `__Secure-cb.*`; every other cookie is dropped, so a cookie
     * planted from a subdomain never reaches it.
     */
    incoming(headers: Headers): Headers {
        if (!this.secure) {
            return headers;
        }
        const out = new Headers(headers);
        const from = `${HOST}${this.prefix}.`;
        const to = `${SECURE}${this.prefix}.`;
        const kept = cookiePairs(headers.get('cookie'))
            .filter(([name]) => name.startsWith(from))
            .map(([name, value]) => `${to}${name.slice(from.length)}=${value}`);
        if (kept.length) {
            out.set('cookie', kept.join('; '));
        } else {
            out.delete('cookie');
        }
        return out;
    }

    /**
     * Set-Cookie headers for the browser. Over https, `__Secure-cb.<name>`
     * becomes `__Host-cb.<name>` when the cookie meets the `__Host-` rules
     * (Secure, Path=/, no Domain); one that doesn't is passed on unchanged
     * and logged once per name (it would then be ignored on the way back).
     */
    outgoing(setCookies: readonly string[]): string[] {
        const out = this.renamed(setCookies);
        // The name beside the session cookie comes, renews and goes with it.
        const start = `${this.sessionCookie}=`;
        const session = out.filter((header) => header.startsWith(start)).pop();
        if (!session) {
            return out;
        }
        const age = /;\s*max-age=(\d+)/i.exec(session)?.[1];
        if (age === '0') {
            return [...out, this.hereSetCookie('', 0)];
        }
        const here = this.nameSession(session.slice(start.length).split(';')[0]!);
        return here ? [...out, this.hereSetCookie(here, age ? Number(age) : undefined)] : out;
    }

    private renamed(setCookies: readonly string[]): string[] {
        if (!this.secure) {
            return [...setCookies];
        }
        const from = `${SECURE}${this.prefix}.`;
        return setCookies.map((header) => {
            const name = header.slice(0, header.indexOf('=')).trim();
            if (!name.startsWith(from)) {
                return header;
            }
            const attributes = header
                .split(';')
                .slice(1)
                .map((part) => {
                    const index = part.indexOf('=');
                    return index < 0
                        ? [part.trim().toLowerCase(), '']
                        : [part.slice(0, index).trim().toLowerCase(), part.slice(index + 1).trim()];
                });
            const has = (key: string) => attributes.some(([k]) => k === key);
            const path = attributes.filter(([k]) => k === 'path').pop()?.[1];
            if (has('domain') || path !== '/' || !has('secure')) {
                if (!this.warned.has(name)) {
                    this.warned.add(name);
                    this.warn(
                        `Auth: the ${name} cookie has a Domain, a Path other than / or no Secure, so it keeps its __Secure- name (and is ignored when it comes back).`,
                    );
                }
                return header;
            }
            return `${HOST}${this.prefix}.${header.slice(from.length)}`;
        });
    }

    /** A response with its Set-Cookie headers renamed (see `outgoing`). */
    response(response: Response): Response {
        const cookies = response.headers.getSetCookie();
        const out = this.outgoing(cookies);
        if (out.length === cookies.length && out.every((cookie, index) => cookie === cookies[index])) {
            return response;
        }
        const headers = new Headers(response.headers);
        headers.delete('set-cookie');
        for (const cookie of out) {
            headers.append('set-cookie', cookie);
        }
        return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
        });
    }
}

/** `a=1; b=2` → `[['a', '1'], ['b', '2']]` (values as sent). */
function cookiePairs(header: string | null | undefined) {
    const pairs: [string, string][] = [];
    for (const part of (header ?? '').split(';')) {
        const index = part.indexOf('=');
        if (index < 0) {
            continue;
        }
        const name = part.slice(0, index).trim();
        if (name) {
            pairs.push([name, part.slice(index + 1).trim()]);
        }
    }
    return pairs;
}
