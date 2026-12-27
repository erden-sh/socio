// How the app names a profile beside its account (factory-393), without React Native, so Node tests hold it.
//
// The broker names a profile by the owner's `alias:` in profiles.yaml, else by its `label:`, else by a label
// it made up: `p-` and 12 hex digits (a Codex home's is `x-`). A made-up one means nothing to a person, so
// the app never shows it: the account's name stands alone, and the session info says the profile has no
// name. The label stays the profile's key everywhere else (New session's choice, the owner map).

/** A label the broker made up for a profile or a Codex home with no name the owner set. */
const GENERATED_LABEL = /^[px]-[0-9a-f]{12}$/;

export const isGeneratedLabel = (label: string): boolean => GENERATED_LABEL.test(label);

/** The profile's name as a person reads it, or null for a made-up label. */
export const profileName = (label: string): string | null => (isGeneratedLabel(label) ? null : label);

/** The session info's Profile row for a profile with no name the owner set. */
export const NO_PROFILE_NAME = 'No name set';

/** "Work · Main": the account, then the profile's name; either alone when the other is missing or made up. */
export function whoWords(account: string | null, label: string): string {
    const parts = [account, profileName(label)].filter((part) => part !== null);
    return parts.length === 0 ? NO_PROFILE_NAME : parts.join(' · ');
}
