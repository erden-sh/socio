import { readApiErrorBody } from '@socio/shared/api-error';
import type { SpecProblem } from '@socio/shared/dataset-query/spec';
import {
    ERDEN_PROJECT_CODES,
    type ErdenProject,
    type ErdenProjectSave,
    type SaveErdenProjectBody,
} from '@socio/shared/erden/api';

import { api, ApiError } from '../../lib/api';
import { postWrite } from '../../lib/change-channel';

import { meanwhile, type Drafts } from './edits';

/** Others' saves since ours began. */
export interface Theirs {
    /** Who, when all of them are by one person who is still here. */
    name?: string;
    /** Their newest. */
    revision: number;
    savedAt?: number;
    /** What they changed that isn't in question. */
    files: string[];
}
export type SaveAnswer =
    | { status: 'saved'; project: ErdenProject; theirs?: Theirs }
    /** `both`: the files each changed in a way of their own. Nothing was saved; the drafts now start from `project`. */
    | { status: 'both'; project: ErdenProject; drafts: Drafts; both: string[]; theirs: Theirs }
    | { status: 'refused'; error: unknown; problems?: SpecProblem[] };

/** One save, as `api` sends it, but with the problems of the files, which that leaves out. */
async function put(id: string, body: SaveErdenProjectBody) {
    const path = `/erden/projects/${encodeURIComponent(id)}`;
    const response = await fetch(`/api${path}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.ok) {
        postWrite(path);
        return { project: data as unknown as ErdenProject };
    }
    const said = readApiErrorBody(data);
    const { status } = response;
    const error = new ApiError(said?.error ?? `Request failed (${status}).`, status, said?.code, said?.params);
    return { error, ...(Array.isArray(data.problems) ? { problems: data.problems as SpecProblem[] } : {}) };
}

/** Who saved after one save, up to another: their name when it was one person, and when. */
export async function whoSaved(id: string, after: number, revision: number): Promise<Omit<Theirs, 'files'>> {
    const { saves } = await api<{ saves: ErdenProjectSave[] }>(`/erden/projects/${encodeURIComponent(id)}/saves`).catch(
        () => ({ saves: [] }),
    );
    const since = saves.filter((save) => save.revision > after && save.revision <= revision);
    const names = new Set(since.map(({ savedByName }) => savedByName));
    const [name] = names;
    // Only the newest saves are listed: one that is missing may be someone else's.
    const whole = since.length === revision - after;
    const savedAt = since[0]?.savedAt;
    return { revision, ...(whole && names.size === 1 && name ? { name } : {}), ...(savedAt ? { savedAt } : {}) };
}

/**
 * Saves these drafts of `from`. When somebody saved meanwhile and changed other
 * files, it goes on top of theirs; it stops only for a file that both changed.
 */
export async function saveProject(from: ErdenProject, drafts: Drafts): Promise<SaveAnswer> {
    let [base, mine] = [from, drafts];
    const others = new Set<string>();
    const theirs = async () => ({
        ...(await whoSaved(from.id, from.revision, base.revision)),
        files: [...others].sort(),
    });
    try {
        // Somebody may save again and again: after a few times, the person decides when to go on.
        for (let tries = 0; ; tries++) {
            const answer = Object.keys(mine).length
                ? await put(from.id, { baseRevision: base.revision, files: mine })
                : { project: base };
            if (answer.project) {
                return {
                    status: 'saved',
                    project: answer.project,
                    ...(others.size ? { theirs: await theirs() } : {}),
                };
            }
            if (answer.error.code !== ERDEN_PROJECT_CODES.conflict || tries === 3) {
                return { status: 'refused', ...answer };
            }
            const now = await api<ErdenProject>(`/erden/projects/${encodeURIComponent(from.id)}`);
            const since = meanwhile(base.files, now.files, mine);
            [base, mine] = [now, since.drafts];
            for (const path of since.others) {
                others.add(path);
            }
            if (since.both.length) {
                return { status: 'both', project: now, drafts: mine, both: since.both, theirs: await theirs() };
            }
        }
    } catch (error) {
        return { status: 'refused', error };
    }
}

/**
 * Makes the files what they were in this earlier save, as a new save on top of
 * the newest one they knew of when it was read. Undefined: they are the same.
 * Whoever saved since isn't written over: that is refused as a conflict.
 */
export async function bringBack({ id, files, latestRevision }: ErdenProject): Promise<ErdenProject | undefined> {
    const newest = await api<ErdenProject>(`/erden/projects/${encodeURIComponent(id)}?revision=${latestRevision}`);
    if (newest.latestRevision !== latestRevision) {
        // Also when the files are those of the newest one they knew: that isn't the newest anymore.
        throw new ApiError('Someone changed this project since it was read.', 409, ERDEN_PROJECT_CODES.conflict);
    }
    const paths = new Set([...Object.keys(newest.files), ...Object.keys(files)]);
    const changes = [...paths].flatMap((path) =>
        files[path] === newest.files[path] ? [] : [[path, files[path] ?? null] as const],
    );
    if (!changes.length) {
        return undefined;
    }
    const answer = await put(id, { baseRevision: latestRevision, files: Object.fromEntries(changes) });
    if (!answer.project) {
        throw answer.error;
    }
    return answer.project;
}
