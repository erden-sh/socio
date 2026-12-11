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
