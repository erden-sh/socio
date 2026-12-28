// How the app names a profile beside its account (factory-393), without React Native, so Node tests hold it.
//
// The broker names a profile by the owner's `alias:` in profiles.yaml, else by its `label:`, else by a label
// it made up: `p-` and 12 hex digits (a Codex home's is `x-`). A made-up one means nothing to a person, so
// the app never shows it: the account's name stands alone, the session info says the profile has no name, and
// a choice between profiles (New session, Start a task) says "Unnamed profile", numbered when there are several.
// The label stays the profile's key: what a choice sends, and the owner map.

/** A label the broker made up for a profile or a Codex home with no name the owner set. */
const GENERATED_LABEL = /^[px]-[0-9a-f]{12}$/;

export const isGeneratedLabel = (label: string): boolean => GENERATED_LABEL.test(label);

/** The profile's name as a person reads it, or null for a made-up label. */
export const profileName = (label: string): string | null => (isGeneratedLabel(label) ? null : label);

/** The session info's Profile row for a profile with no name the owner set. */
export const NO_PROFILE_NAME = 'No name set';

/**
 * Where something came from in one word, for a line that names one: the profile's name, else its account's (a
 * made-up label says nothing), else null.
 */
export const fromWords = (account: string | null, label: string): string | null => profileName(label) ?? account;

/** A title that must name where it came from: `fromWords`, else `NO_PROFILE_NAME`. */
export const fromTitle = (account: string | null, label: string): string =>
    fromWords(account, label) ?? NO_PROFILE_NAME;

/** A profile with no name the owner set, in a choice between profiles. */
export const UNNAMED_PROFILE = 'Unnamed profile';

/**
 * Each profile's name in a choice between them, by its label (the key the choice sends): its own name, else
 * "Unnamed profile", numbered in the list's order when there are several, so they stay apart.
 */
export function profileChoiceNames(labels: readonly string[]): ReadonlyMap<string, string> {
    const unnamed = labels.filter(isGeneratedLabel);
    return new Map(
        labels.map((label) => {
            const at = unnamed.indexOf(label);
            return [label, at < 0 ? label : unnamed.length === 1 ? UNNAMED_PROFILE : `${UNNAMED_PROFILE} ${at + 1}`];
        }),
    );
}

/** A task card's header when it has nothing else to say: no goal, and a made-up label. */
export const UNNAMED_TASK = 'A task';

/** "Work · Main": the account, then the profile's name; either alone when the other is missing or made up. */
export function whoWords(account: string | null, label: string): string {
    const parts = [account, profileName(label)].filter((part) => part !== null);
    return parts.length === 0 ? NO_PROFILE_NAME : parts.join(' · ');
}
