/**
 * The workspace's directory for person fields (CB-451, build step 10):
 * `GET /api/people` and `POST /api/people/lookup`, over the same people
 * the views name in their `users` maps (`DataSpace.viewPeople`).
 *
 * A member sees of another person only what a page's `users` map shows:
 * their id, name and avatar, never their email, role or sign-in. The
 * directory offers active people alone; a lookup names deactivated people
 * too (`active: false`), and socios the caller may see by their name.
 */
import {
    PEOPLE_DIRECTORY_LIMITS,
    type DirectoryPerson,
    type PeopleDirectory,
    type ViewUser,
} from '@socio/shared/dataset-views/contract';
import { compareText } from '@socio/shared/locale';

export interface ViewPerson {
    id: string;
    name: string;
    active: boolean;
}

const SOCIO_PREFIX = 'socio:';

/** Text compared without regard to case or accents. */
const folded = (text: string) =>
    text
        .normalize('NFD')
        .replace(/\p{Diacritic}/gu, '')
        .toLowerCase();

/**
 * One page of the directory: active people by name then id, those whose
 * name holds `q`, from the `cursor`th on (a count: the directory is the
 * workspace's members, whom every member may list).
 */
export function directoryPage(
    people: readonly ViewPerson[],
    query: { q?: string | undefined; limit?: number | undefined; cursor?: string | undefined },
    schema: number,
): PeopleDirectory {
    const wanted = query.q?.trim() ? folded(query.q.trim()) : '';
    const listed: DirectoryPerson[] = people
        .filter((person) => person.active && (!wanted || folded(person.name).includes(wanted)))
        .sort((a, b) => compareText(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((person) => ({ id: person.id, name: person.name, avatar: null }));
    const from = Number(query.cursor ?? 0);
    const limit = query.limit ?? PEOPLE_DIRECTORY_LIMITS.page;
    const page = listed.slice(from, from + limit);
    const end = from + page.length;
    return { schema, people: page, next: end < listed.length ? String(end) : null };
}

/**
 * Names for ids: each person the workspace knows (deactivated ones with
 * `active: false`) and each `socio:<id>` the caller may see; any other id
 * is left out, and shown as an unknown person.
 */
export function lookupPeople(
    people: readonly ViewPerson[],
    ids: readonly string[],
    socioName: (id: string) => string | undefined,
): Record<string, ViewUser> {
    const byId = new Map(people.map((person) => [person.id, person]));
    const users: Record<string, ViewUser> = {};
    for (const id of new Set(ids)) {
        if (id.startsWith(SOCIO_PREFIX)) {
            const name = socioName(id.slice(SOCIO_PREFIX.length));
            if (name !== undefined) {
                users[id] = { name, avatar: null, active: true };
            }
            continue;
        }
        const person = byId.get(id);
        if (person) {
            users[id] = { name: person.name, avatar: null, active: person.active };
        }
    }
    return users;
}
