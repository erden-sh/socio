// The server's version at the foot of Settings (CB-501), under the app's own two lines:
// "Server: Socio v0.51.0 (1a2b3c4)", as the web's Settings says "Socio v0.51.0 (1a2b3c4)".
// No React Native, so tests/shell runs it under Node.
//
// - The version is the one the scope's version rules hold (src/sync/versions.ts): `GET /api/state`'s
//   `version`, the highest seen, kept in the registry, so it is known at a cold start offline too.
// - The commit is `GET /api/releases?limit=0`'s (the web's footer asks the same), read while Settings
//   is open, and shown only beside the version it was read with: a deploy since never pairs a new
//   version with the old build's commit.
// - Nothing shows until a version is known, nor for '0.0.0' (a server that can't read its own).
//   While the server is away the line keeps the last version known and says so: "· last known".

import { isReleaseVersion } from '@socio/shared/updates/release-seen';
import type { ReleasesResponse } from '@socio/shared/updates/releases';

import { settings, type Words } from '../i18n/words';

/** Where the commit is read: the web's footer asks the same (packages/client's app-version.ts). */
export const SERVER_RELEASES_PATH = '/api/releases?limit=0';

/** What the releases answer says of the running server. */
export interface ServerBuild {
    readonly version: string;
    readonly commit: string | null;
}

/** The running server's version and commit from `GET /api/releases?limit=0`'s body, or null when it reads as neither. */
export function parseServerBuild(body: unknown): ServerBuild | null {
    if (body === null || typeof body !== 'object') {
        return null;
    }
    const { current, commit } = body as Partial<ReleasesResponse>;
    if (!isReleaseVersion(current)) {
        return null;
    }
    return { version: current, commit: typeof commit === 'string' && commit.trim() !== '' ? commit.trim() : null };
}

/**
 * The footer's server line: "Server: Socio v0.51.0 (1a2b3c4)", " · last known" added while the server
 * is away (`offline`), or null while no version is known. `build` gives the commit when its version
 * is the one shown.
 */
export function serverVersionLine(version: string | null, build: ServerBuild | null, offline: boolean): string | null {
    const shown = shownServer(version, build);
    if (shown === null) {
        return null;
    }
    const { commit } = shown;
    return `Server: Socio v${shown.version}${commit === null ? '' : ` (${commit})`}${offline ? ' · last known' : ''}`;
}

/** The version shown and its commit's first 7 characters, or null while no version is known. */
function shownServer(version: string | null, build: ServerBuild | null) {
    if (version === null || !isReleaseVersion(version) || version === '0.0.0') {
        return null;
    }
    const commit = build !== null && build.version === version ? build.commit : null;
    return { version, commit: commit === null ? null : commit.slice(0, 7) };
}

/**
 * The footer's server line as Settings says it (`app.settings`), the same parts as
 * `serverVersionLine`, which stays English for what the footer copies into a bug report.
 */
export function serverVersionWords(version: string | null, build: ServerBuild | null, offline: boolean): Words | null {
    const shown = shownServer(version, build);
    if (shown === null) {
        return null;
    }
    const line =
        shown.commit === null
            ? settings('build.server', { version: shown.version })
            : settings('build.server', { version: shown.version, commit: shown.commit, context: 'commit' });
    return offline ? settings('build.last-known', { line }) : line;
}
