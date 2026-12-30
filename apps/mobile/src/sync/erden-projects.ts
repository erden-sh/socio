import type { ErdenProject, ErdenProjectSave, ErdenProjectSummary, ErdenProjectWords } from '@socio/shared/erden/api';

import type { SqlConnection } from '../data';
import type { AuthedFetch } from '../net/authed-fetch';

import { type BoundedItem, type BoundedKindDefinition, createBoundedStore } from './bounded-kind';
import { SnapshotShapeError } from './errors';

// Erden projects, to read: one bounded kind (bounded-kind.ts) that holds, each
// under a key of its own, whatever a screen opened, so it opens again offline:
// - `list` and `list/archived`: the projects, `GET /api/erden/projects`;
// - `p/<id>`: a project as it is now, with its files;
// - `p/<id>/saves`: who saved it and when, the newest first;
// - `p/<id>/save/<revision>`: its files as one save left them. They never
//   change, so a copy is current and isn't read again. What else that answer
//   says (the name, the newest revision, whether it is archived) is of the day
//   it was read: a screen takes it from `p/<id>`;
// - `p/<id>/words/<revision>/<language>`: what a save says in words. The server
//   picks the texts for the language someone chose in Socio, then for the one
//   the request asks for (the app's), so each language is a copy.
// A 404 may be of one save, of the project or of the whole feature (its flag is
// off), and doesn't say which. So what is around it is asked too: after one of a
// project's copies the project, and after the project the list. A project that
// is gone takes its copies with it, and the list takes them all.
// Read only: nothing here saves, checks or waits in the outbox.
// No React Native: tests/sync runs it under Node.

export const ERDEN_PROJECTS_KIND = 'erden-projects';
/** Copies kept on disk at most, of every sort, and about how many characters. */
export const ERDEN_PROJECTS_KEPT = 200;
export const ERDEN_PROJECTS_CHARS = 20_000_000;

type Copy = ErdenProjectSummary[] | ErdenProject | ErdenProjectSave[] | ErdenProjectWords;

const LIST = 'list';
const AT = '/api/erden/projects';
const projectKey = (id: string) => `p/${encodeURIComponent(id)}`;

function pathOf(key: string): string {
    if (key.startsWith(LIST)) {
        return key === LIST ? AT : `${AT}?archived=true`;
    }
    const [, id, part, revision] = key.split('/');
    const project = `${AT}/${id}`;
    switch (part) {
        case 'save':
            return `${project}?revision=${revision}`;
        case 'words':
            return `${project}/words?revision=${revision}`;
        case 'saves':
            return `${project}/saves`;
        default:
            return project;
    }
}

type Is = (value: unknown) => boolean;
const isText: Is = (value) => typeof value === 'string';
const isNumber: Is = (value) => typeof value === 'number';
const isYesNo: Is = (value) => typeof value === 'boolean';
const orNull =
    (is: Is): Is =>
    (value) =>
        value === null || is(value);
const maybe =
    (is: Is): Is =>
    (value) =>
        value === undefined || is(value);
const listOf =
    (is: Is): Is =>
    (value) =>
        Array.isArray(value) && value.every(is);
/** An object with these fields. More of them, a newer server's, are no matter. */
const shape =
    (fields: Readonly<Record<string, Is>>): Is =>
    (value) =>
        typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value) &&
        Object.entries(fields).every(([name, is]) => is((value as Record<string, unknown>)[name]));

const SUMMARY = {
    id: isText,
    name: isText,
    namespace: isText,
    revision: isNumber,
    createdAt: isNumber,
    updatedAt: isNumber,
    archivedAt: orNull(isNumber),
};
const isList = shape({ projects: listOf(shape(SUMMARY)) });
const isProject = shape({
    ...SUMMARY,
    latestRevision: isNumber,
    canEdit: isYesNo,
    canCheck: maybe(isYesNo),
    files: (value) => shape({})(value) && Object.values(value as object).every(isText),
});
const isSaves = shape({
    saves: listOf(shape({ revision: isNumber, savedAt: isNumber, savedByName: orNull(isText) })),
});

const SAID = { text: isText, lang: maybe(isText) };
const isSaid = shape(SAID);
/** Words name other words, and rules, by their places in the lists: each has to be there. */
const isWords: Is = (value) => {
    const lists = (shape({ words: listOf(() => true), rules: listOf(() => true) })(value) ? value : {}) as {
        words?: unknown[];
        rules?: unknown[];
    };
    const placeIn =
        (all: unknown[] = []): Is =>
        (place) =>
            Number.isInteger(place) && (place as number) >= 0 && (place as number) < all.length;
    const isRef = shape({ ...SAID, word: maybe(placeIn(lists.words)) });
    const isWord = shape({
        kind: isText,
        name: isText,
        file: isText,
        label: maybe(isSaid),
        meaning: maybe(isSaid),
        also: listOf(shape({ file: isText, labels: listOf(isSaid), meanings: listOf(isSaid) })),
        kindOf: listOf(isRef),
        rules: listOf(shape({ rule: placeIn(lists.rules), from: maybe(isRef) })),
        moreRules: isNumber,
    });
    return shape({ words: listOf(isWord), rules: listOf(isSaid), moreWords: isNumber, rest: isYesNo })(value);
};
const isProjectWords = shape({ revision: isNumber, words: orNull(isWords) });

function parseCopy(path: string, body: unknown): Copy {
    const checked = <T>(is: Is) => {
        if (!is(body)) {
            throw new SnapshotShapeError(path, 'not what this address answers.');
        }
        return body as T;
    };
    const place = path.split('?')[0]!;
    if (place === AT) {
        return checked<{ projects: ErdenProjectSummary[] }>(isList).projects;
    }
    if (place.endsWith('/saves')) {
        return checked<{ saves: ErdenProjectSave[] }>(isSaves).saves;
    }
    return place.endsWith('/words') ? checked<ErdenProjectWords>(isProjectWords) : checked<ErdenProject>(isProject);
}

export const ERDEN_PROJECTS: BoundedKindDefinition<Copy> = {
    name: ERDEN_PROJECTS_KIND,
    format: 1,
    bounds: { items: ERDEN_PROJECTS_KEPT, chars: ERDEN_PROJECTS_CHARS },
    path: pathOf,
    headers(key) {
        const [, , part, , language] = key.split('/');
        return part === 'words' ? { 'accept-language': decodeURIComponent(language!) } : undefined;
    },
    parse: parseCopy,
};

export interface ErdenProjectCopies {
    /** The projects in use, or the archived ones. */
    list(archived?: boolean): BoundedItem<ErdenProjectSummary[]>;
    /** A project as it is now. */
    project(id: string): BoundedItem<ErdenProject>;
    /** A project's copy on disk, for a start that opens on it; null without one. */
    preload(id: string): Promise<ErdenProject | null>;
    /** Its files as one save left them. */
    save(id: string, revision: number): BoundedItem<ErdenProject>;
    saves(id: string): BoundedItem<ErdenProjectSave[]>;
    /** What a save says in words, for someone who reads the app in `language`. */
    words(id: string, revision: number, language: string): BoundedItem<ErdenProjectWords>;
    /** Resolves once every disk step asked so far has been tried. */
    flush(): Promise<void>;
    close(): Promise<void>;
}

export interface ErdenProjectCopiesOptions {
    readonly db: SqlConnection;
    readonly fetch: AuthedFetch;
    readonly signal?: AbortSignal;
    readonly onError?: (error: unknown) => void;
    readonly now?: () => number;
}

/** Opens the scope's Erden projects on its cache.db. */
export function createErdenProjectCopies(options: ErdenProjectCopiesOptions): ErdenProjectCopies {
    const { onError = () => {} } = options;
    const store = createBoundedStore<Copy>({
        definition: ERDEN_PROJECTS,
        ...options,
        pinned: () => [LIST],
        fresh: (key) => key.split('/')[2] === 'save',
        onGone: (key) => {
            const [kind, id, part] = key.split('/');
            if (kind === LIST) {
                // The list that was asked stays for its screen, which reads it again when the flag is back.
                store.dropKeys((other) => other !== key).catch(onError);
            } else if (part === undefined) {
                store.dropPrefix(`${key}/`).catch(onError);
                ask(LIST);
            } else {
                ask(`${kind}/${id}`);
            }
        },
    });
    const ask = (key: string) => void store.item(key).refresh().catch(onError);
    // Each sort of key has its own sort of copy: `parseCopy` checked it by its path.
    const item = <T extends Copy>(key: string) => store.item(key) as BoundedItem<Copy> as BoundedItem<T>;
    return {
        list: (archived = false) => item(archived ? `${LIST}/archived` : LIST),
        project: (id) => item(projectKey(id)),
        preload: async (id) => (await store.preload(projectKey(id))).state.value as ErdenProject | null,
        save: (id, revision) => item(`${projectKey(id)}/save/${revision}`),
        saves: (id) => item(`${projectKey(id)}/saves`),
        words: (id, revision, language) => item(`${projectKey(id)}/words/${revision}/${encodeURIComponent(language)}`),
        flush: () => store.flush(),
        close: () => store.close(),
    };
}
