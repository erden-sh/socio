/**
 * What the sign-in page's brand panel shows on wide screens: one item a
 * page load, picked at random. `text` names its words in the
 * `shell.sign-in` dictionary (`panel.items.<text>`), so they're translated;
 * `attribution` is a person's name, shown as is. `source` is for the
 * review of the content only, never shown.
 *
 * Placeholders until the real content is approved.
 */
export type SignInPanelItem = {
    kind: 'testimonial' | 'quote' | 'fact';
    text: SignInPanelText;
    /** Who said it; facts may have none. */
    attribution?: string;
    /** Where it comes from, for the review. */
    source: string;
};

/** The item keys under `shell.sign-in:panel.items`. */
export type SignInPanelText = 'write-things-down' | 'invent-the-future' | 'shared-pages';

export const SIGN_IN_PANEL_ITEMS: readonly SignInPanelItem[] = [
    { kind: 'fact', text: 'write-things-down', source: 'Placeholder, to be replaced after review.' },
    {
        kind: 'quote',
        text: 'invent-the-future',
        attribution: 'Alan Kay',
        source: 'Placeholder, to be replaced after review.',
    },
    { kind: 'fact', text: 'shared-pages', source: 'Placeholder, to be replaced after review.' },
];

/** One item, for `random` in [0, 1). */
export function pickSignInPanelItem(
    items: readonly SignInPanelItem[] = SIGN_IN_PANEL_ITEMS,
    random = Math.random(),
): SignInPanelItem | undefined {
    return items[Math.floor(random * items.length)];
}
