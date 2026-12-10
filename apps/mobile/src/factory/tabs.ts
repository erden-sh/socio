// The Factory app's tabs, as plain data (Node tests hold it; the navigator is tabs.tsx). The bar shows
// them in this list's order, so renaming, reordering, adding or dropping a tab is a change to this list
// alone. Until the owner approves the design board (memos/factory-ux/board.html) the tabs are today's
// screens; the board's names and order replace them then. iOS only: the system draws the bar with
// SF Symbols. Android keeps the one-page home (factory-home.tsx) until a real Android user asks.

/** A screen a tab can show; tabs.tsx maps each to its component (a missing one fails the typecheck). */
export type FactoryScreenId = 'waiting' | 'work' | 'accounts';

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
        name: 'Waiting',
        title: 'Waiting',
        screen: 'waiting',
        sfSymbol: { normal: 'bell', selected: 'bell.fill' },
        testID: 'tab-waiting',
    },
    {
        name: 'Work',
        title: 'Work',
        screen: 'work',
        sfSymbol: { normal: 'checklist', selected: 'checklist' },
        testID: 'tab-work',
    },
    {
        name: 'Accounts',
        title: 'Accounts',
        screen: 'accounts',
        sfSymbol: { normal: 'gauge.with.dots.needle.50percent', selected: 'gauge.with.dots.needle.50percent' },
        testID: 'tab-accounts',
    },
];

/**
 * Where a factory screen that failed to draw can go: back when its stack can, else nowhere (Try again
 * stays). The Factory app has no root gate, so Socio's way out (Add workspace, the shell) never applies.
 */
export const factoryWayOut = (_route: string, canGoBack: boolean): 'back' | null => (canGoBack ? 'back' : null);

/** Whether the app shows tabs on this platform (iOS only; Android keeps the one-page home). */
export const hasFactoryTabs = (os: string) => os === 'ios';
