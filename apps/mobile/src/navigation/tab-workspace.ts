import type { TabName } from './tabs';

// The workspace selector at the start of a tab root's bar (a TestFlight ask,
// 2026-12-05: "keep the workspace selector visible in all pages that have
// space for it, top-left"). Home's bar led with it already (CB-431,
// `WorkspaceBarButton`); each tab's root has it now, the same button opening the
// same drawer. A page pushed in a tab has Back in that place, so only a tab's
// root calls it. No React Native here: tests/navigation/tab-workspace.test.ts
// runs it under Node.
//
// Its form follows the room the bar leaves it:
// - `named`, the logo, the name and the chevron: Home's bar, which has no title,
//   and iOS's large-title roots, whose first row holds only the bar's items (the
//   title sits on a row of its own below them);
// - `logo`, the logo and the chevron: Android's roots, where Material's top app
//   bar puts the tab's title on the same row, right after it. The name stays in
//   what screen readers say (`workspacesLabel`).
// The name truncates before it reaches the bar's end items, and on a root whose
// large title collapses into an inline one it leaves that title a short title's
// room beside them (UIKit moves a centered title aside, or truncates it, rather
// than lay it over an item; a 393 pt iPhone still shows "Workspace A" whole).
// iOS's Search hides the bar while its field has the focus, as the system does.

export type WorkspaceSelectorForm = 'named' | 'logo';

/** How a tab's root shows the workspace selector on `os`. */
export function tabWorkspaceSelector(tab: TabName, os: string): WorkspaceSelectorForm {
    return tab === 'Home' || os === 'ios' ? 'named' : 'logo';
}

/** Whether `tab`'s root has a title that shares the bar's row once it collapses (all but Home's). */
export const tabHasInlineTitle = (tab: TabName): boolean => tab !== 'Home';

/** The bar's two margins and the spacing before its end items, in points (Home's 150 with two). */
const BAR_MARGINS = 46;

/** One item at the bar's end (a 44 pt button in its glass, with the spacing between), in points. */
const END_ITEM = 52;

/** The room a collapsed inline title keeps beside the end items ("Chats", "More"), with its spacing, in points. */
export const INLINE_TITLE_ROOM = 96;

/** The smallest the selector gets: its logo and chevron in a 44 pt target, in points. */
export const WORKSPACE_SELECTOR_MIN = 64;

/** What a bar keeps for its end items (`endItems` of them) and its margins, in points. */
export const workspaceBarReserve = (endItems: number): number => BAR_MARGINS + END_ITEM * Math.max(0, endItems);

/**
 * The selector's widest, in a window `width` points wide: up to the bar's end items, and with an
 * inline title, up to the room that title keeps beside them. Never under its logo and chevron.
 */
export function workspaceSelectorMaxWidth(
    width: number,
    bar: { readonly endItems: number; readonly inlineTitle: boolean },
): number {
    const toEnd = width - workspaceBarReserve(bar.endItems);
    const widest = bar.inlineTitle ? toEnd - INLINE_TITLE_ROOM : toEnd;
    return Math.max(WORKSPACE_SELECTOR_MIN, widest);
}
