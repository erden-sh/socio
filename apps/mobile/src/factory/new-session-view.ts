import type { BacklogAnswer } from '../net/factory/backlog';
import type { WorkList } from '../net/factory/work';

// What New session's sheet offers (board N2), without React Native, so Node tests hold it: only the
// start route's own fields (BROKER.md `POST /api/start`: profile, a folder or a project, goal, kind).
//
// A broker with `projects` in its work list (socio-plugins#321) starts a task in a new worktree of a project's
// repo, so the sheet picks a project, not a folder (socio-228). The projects are the backlog's streams only (the
// owner's choice): each joined with the broker's `projects` by id, and one the broker doesn't map shows "No repo
// yet" and can't be started. A broker without `projects` keeps the folder list.

/** No kind sent: the broker uses its default. */
export const KIND_AUTO = 'Auto';

/** Where it runs, in BROKER.md's words: the start route can't choose an account or a machine. */
export const PLACEMENT_NOTE = 'The factory places it on an account with room.';

/** The folders a profile has worked in: the only places the phone may start work. */
export function profileFolders(list: WorkList | null, profile: string | null): readonly string[] {
    return profile === null ? [] : (list?.profiles.find((candidate) => candidate.label === profile)?.cwds ?? []);
}

/** A project the sheet offers: a backlog stream, and whether the broker has its repo. */
export interface ProjectChoice {
    readonly id: string;
    readonly name: string;
    readonly repo: boolean;
}

/** What the sheet's second row picks: a folder (an older broker), or a project, with the projects as read now. */
export type StartPlace =
    | { readonly by: 'folder' }
    | {
          readonly by: 'project';
          /** The backlog's streams joined with the broker's projects; empty while the backlog reads. */
          readonly projects: readonly ProjectChoice[];
          /** The backlog is still being read. */
          readonly reading: boolean;
      };

/** The one line under the project row: what the list is, and where other work goes. */
export const PROJECTS_NOTE = "These are the backlog's projects. For other work, add a project to the backlog first.";

/** Why a project without a repo can't start, in one line. */
export const NO_REPO = 'No repo yet';
export const NO_REPO_WHY =
    "No repo yet: this factory has no checkout of it to make a worktree from, so it can't start here.";

/**
 * Folder or project, and which projects (the backlog's streams, in its order, joined with the broker's by id). Without
 * the backlog to name them (an older plugin, a member it isn't shown to, a broker reached directly), the broker's own
 * projects with a repo are offered by their ids.
 */
export function startPlace(list: WorkList | null, backlog: BacklogAnswer | null, backlogReading: boolean): StartPlace {
    const projects = list?.projects ?? null;
    if (projects === null) {
        return { by: 'folder' };
    }
    const repo = new Set(projects.filter((project) => project.repo).map((project) => project.id));
    if (backlog?.available === true) {
        return {
            by: 'project',
            projects: backlog.streams.map((stream) => ({
                id: stream.id,
                name: stream.name,
                repo: repo.has(stream.id),
            })),
            reading: false,
        };
    }
    if (backlogReading) {
        return { by: 'project', projects: [], reading: true };
    }
    return {
        by: 'project',
        projects: [...repo].map((id) => ({ id, name: id, repo: true })),
        reading: false,
    };
}

/** The project menu's items: each project by name, one without a repo saying so. */
export function projectMenu(place: StartPlace): readonly { readonly name: string; readonly label: string }[] {
    return place.by === 'project'
        ? place.projects.map((project) => ({
              name: project.id,
              label: project.repo ? project.name : `${project.name} · ${NO_REPO}`,
          }))
        : [];
}

/** Auto, then the broker's own kinds. */
export function kindChoices(list: WorkList | null): readonly { readonly name: string; readonly label: string }[] {
    return [{ name: KIND_AUTO, label: KIND_AUTO }, ...(list?.kinds ?? []).map((kind) => ({ name: kind, label: kind }))];
}

/** What the sheet holds: each choice as made, null before one (the folder with the profile it was made under). */
export interface StartChoices {
    readonly profile: string | null;
    readonly folder: { readonly profile: string; readonly cwd: string } | null;
    /** A project's id; it stays chosen across profiles (every profile may start one). */
    readonly project?: string | null;
    readonly kind: string | null;
}

/**
 * The project as chosen against the projects as read now: a listed one (with or without a repo, so the sheet can say
 * why it can't start), or the one project with a repo when there is just one; null otherwise.
 */
export function currentProject(place: StartPlace, chosen: string | null | undefined): ProjectChoice | null {
    if (place.by !== 'project') {
        return null;
    }
    const listed = place.projects.find((project) => project.id === chosen);
    if (listed !== undefined) {
        return listed;
    }
    return place.projects.length === 1 && place.projects[0]?.repo === true ? place.projects[0] : null;
}

/** Why Start can't go yet with a project (null when it can): the project's own reason first. */
export function projectStartProblem(
    profile: string | null,
    project: ProjectChoice | null,
    goal: string,
): string | null {
    if (profile === null) {
        return 'Pick an account profile.';
    }
    if (project === null) {
        return 'Pick a project.';
    }
    if (!project.repo) {
        return NO_REPO_WHY;
    }
    return goal.trim() === '' ? 'Say what the task is.' : null;
}

/** How long the sheet looks for a start the factory is still making before it offers Retry. */
export const STARTING_WAIT_MS = 120_000;
/** How often it reads the work list again while it looks. */
export const STARTING_POLL_MS = 4_000;
export const STARTING_NOTE = 'Making a fresh worktree can take a minute. The session opens here once it starts.';
export const STARTING_LATE =
    "It hasn't shown up yet. It may still be starting: Retry looks again, and Sessions lists it once it starts.";

/** What the sheet looks for once a start was sent and not answered: a task it didn't list before, of this start. */
export interface StartWatch {
    readonly profile: string;
    readonly goal: string;
    /** Task ids listed when Start was pressed. */
    readonly before: ReadonlySet<string>;
}

/** The new task a start made, once the work list shows it (the newest one if two match), else null. */
export function startedTask(list: WorkList | null, watch: StartWatch): string | null {
    // The broker cuts a listed goal at 160 characters, ending it with an ellipsis.
    const same = (listed: string) =>
        listed === watch.goal || (listed.endsWith('…') && watch.goal.startsWith(listed.slice(0, -1)));
    const found = (list?.tasks ?? [])
        .filter((task) => !watch.before.has(task.id) && task.label === watch.profile && same(task.goal))
        .sort((a, b) => b.updated - a.updated);
    return found[0]?.id ?? null;
}

/**
 * The choices that count against the list as it reads now (Sol r1 on #250): a profile, folder or kind
 * the list no longer has is dropped; a folder chosen under another profile is dropped; the one profile
 * there is, and the one folder it has used, are chosen already.
 */
export function currentChoices(
    list: WorkList | null,
    chosen: StartChoices,
): { readonly profile: string | null; readonly cwd: string | null; readonly kind: string | null } {
    const profiles = list?.profiles ?? [];
    const listed = chosen.profile !== null && profiles.some((candidate) => candidate.label === chosen.profile);
    const profile = listed ? chosen.profile : profiles.length === 1 ? (profiles[0]?.label ?? null) : null;
    const folders = profileFolders(list, profile);
    const folder = chosen.folder;
    const cwd =
        folder !== null && folder.profile === profile && folders.includes(folder.cwd)
            ? folder.cwd
            : folders.length === 1
              ? (folders[0] ?? null)
              : null;
    const kind = chosen.kind !== null && (list?.kinds ?? []).includes(chosen.kind) ? chosen.kind : null;
    return { profile, cwd, kind };
}
