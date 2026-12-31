import { expect } from 'vitest';

const life = (header: string) => /;\s*max-age=(\d+)/i.exec(header)?.[1];

/**
 * What every answer to a browser keeps to: a session cookie, set or cleared,
 * comes with the cookie that names the session, for the same time.
 */
export function expectSessionNamed(response: Response) {
    const last = (name: string) =>
        response.headers
            .getSetCookie()
            .filter((header) => header.slice(0, header.indexOf('=')).endsWith(name))
            .pop();
    const session = last('cb.session_token');
    if (session) {
        const here = last('cb.session_here');
        expect(here, 'a session cookie without the one that names the session').toBeDefined();
        expect(life(here!)).toBe(life(session));
    }
    return response;
}
