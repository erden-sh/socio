import type { WorkList } from '../net/factory/work';

// What New session's sheet offers (board N2), without React Native, so Node tests hold it: only the
// start route's own fields (BROKER.md `POST /api/start`: profile, folder, goal, kind).

/** No kind sent: the broker uses its default. */
export const KIND_AUTO = 'Auto';

/** Where it runs, in BROKER.md's words: the start route can't choose an account or a machine. */
export const PLACEMENT_NOTE = 'The factory places it on an account with room.';

/** The folders a profile has worked in: the only places the phone may start work. */
export function profileFolders(list: WorkList | null, profile: string | null): readonly string[] {
    return profile === null ? [] : (list?.profiles.find((candidate) => candidate.label === profile)?.cwds ?? []);
}

/** Auto, then the broker's own kinds. */
export function kindChoices(list: WorkList | null): readonly { readonly name: string; readonly label: string }[] {
    return [{ name: KIND_AUTO, label: KIND_AUTO }, ...(list?.kinds ?? []).map((kind) => ({ name: kind, label: kind }))];
}

/** What the sheet holds: each choice as made, null before one (the folder with the profile it was made under). */
export interface StartChoices {
    readonly profile: string | null;
    readonly folder: { readonly profile: string; readonly cwd: string } | null;
    readonly kind: string | null;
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
