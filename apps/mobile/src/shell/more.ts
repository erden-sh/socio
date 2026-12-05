import { shell, type Words } from '../i18n/words';

// The More tab's own words, under Node: its two sections' headings and the Account row. Its module
// rows say the web's names of the features (tabs.ts's `moreRows`, `modules` keys).

/** The Account section's heading and its one row's title. */
export const ACCOUNT_LINE = shell('more.account');

/** The modules' section's heading. */
export const WORKSPACE_LINE = shell('more.workspace');

/** A module's placeholder page (more-item.tsx): its screens come later. */
export const LATER_LINE = shell('more.later');

/** What a screen reader says for the Account row: with the Unsent list's count, when it has any. */
export function accountLabel(unsent: number): Words {
    return unsent > 0 ? shell('more.account-unsent', { count: unsent }) : ACCOUNT_LINE;
}
