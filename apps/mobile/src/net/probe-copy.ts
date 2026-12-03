import { gettingIn, type Words } from '../i18n/words';

import type { ProbeProblem } from './probe';

// What the add-workspace screen says for each probe problem:
// plain words, never the
// server's text. Every redirect problem, a 403 "Unrecognized host." and any
// answer that isn't a sign-in view mean the address doesn't lead to a
// workspace; an address the build refuses means the app can't reach it.
// Each line is a key of `app.getting-in` (words.ts); the screen says it.

export const NOT_SOCIO = gettingIn('probe.not-socio');
export const NOT_AVAILABLE = gettingIn('probe.not-available');
export const CANT_CHECK = gettingIn('probe.cant-check');
export const CANT_REACH = gettingIn('probe.cant-reach');
export const SERVER_OUTDATED = gettingIn('probe.server-outdated');

const COPY: Record<ProbeProblem, Words> = {
    empty: gettingIn('probe.empty'),
    unreadable: gettingIn('probe.unreadable'),
    scheme: gettingIn('probe.scheme'),
    userinfo: gettingIn('probe.userinfo'),
    insecure: NOT_AVAILABLE,
    port: NOT_AVAILABLE,
    unreachable: CANT_REACH,
    'server-error': CANT_CHECK,
    'unrecognized-host': NOT_SOCIO,
    'not-socio': NOT_SOCIO,
    'redirect-twice': NOT_SOCIO,
    'redirect-path': NOT_SOCIO,
    'redirect-insecure': NOT_SOCIO,
    'redirect-invalid': NOT_SOCIO,
    'server-outdated': SERVER_OUTDATED,
};

/** The line the screen shows for `problem`. */
export function probeCopy(problem: ProbeProblem): Words {
    return COPY[problem];
}
