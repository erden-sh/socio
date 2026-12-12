// The Factory app's tabs, as plain data (Node tests hold it; the navigator is tabs.tsx). The bar shows
// them in this list's order, so renaming, reordering, adding or dropping a tab is a change to this list
// alone. The design board (memos/factory-ux/board.html, approved 2026-12-11) has Inbox, Sessions,
// Projects and Capacity; each arrives with its flow's pull request, replacing today's screens. iOS only: the system draws the bar with
// SF Symbols. Android keeps the one-page home (factory-home.tsx) until a real Android user asks.

/** A screen a tab can show; tabs.tsx maps each to its component (a missing one fails the typecheck). */
export type FactoryScreenId = 'inbox' | 'sessions' | 'projects' | 'capacity';

export interface FactoryTab {
    /** The route's name, unique: `Waiting` (its root is `WaitingRoot`). */
    readonly name: string;
    readonly title: string;
    readonly screen: FactoryScreenId;
    /** SF Symbols by name: the bar's icon, and the selected tab's. */
    readonly sfSymbol: { readonly normal: string; readonly selected: string };
    readonly testID: string;
}

export const FACTORY_TABS: readonly FactoryTab[] = [
    {
        name: 'Inbox',
        title: 'Inbox',
        screen: 'inbox',
        sfSymbol: { normal: 'tray', selected: 'tray.fill' },
        testID: 'tab-inbox',
    },
    {
        name: 'Sessions',
        title: 'Sessions',
        screen: 'sessions',
        sfSymbol: { normal: 'bubble.left.and.bubble.right', selected: 'bubble.left.and.bubble.right.fill' },
        testID: 'tab-sessions',
    },
    {
        name: 'Projects',
        title: 'Projects',
        screen: 'projects',
        sfSymbol: { normal: 'folder', selected: 'folder.fill' },
        testID: 'tab-projects',
    },
    {
        name: 'Capacity',
        title: 'Capacity',
        screen: 'capacity',
        sfSymbol: { normal: 'gauge.with.dots.needle.50percent', selected: 'gauge.with.dots.needle.50percent' },
        testID: 'tab-capacity',
    },
];

/**
 * Where a factory screen that failed to draw can go: back when its stack can, else nowhere (Try again
 * stays). The Factory app has no root gate, so Socio's way out (Add workspace, the shell) never applies.
 */
export const factoryWayOut = (_route: string, canGoBack: boolean): 'back' | null => (canGoBack ? 'back' : null);

/** Whether the app shows tabs on this platform (iOS only; Android keeps the one-page home). */
export const hasFactoryTabs = (os: string) => os === 'ios';
