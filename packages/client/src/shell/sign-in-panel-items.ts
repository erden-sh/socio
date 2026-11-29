/**
 * What the sign-in page's brand panel shows on wide screens: one item a
 * page load, picked at random. `text` names its words in the
 * `shell.sign-in` dictionary (`panel.items.<text>`), so they're translated;
 * `attribution` (who said it, or where a number comes from, with the year)
 * is shown as written. `source` is where it was checked, for the review of
 * the content only, never shown.
 */
export type SignInPanelItem = {
    kind: 'testimonial' | 'quote' | 'fact';
    text: SignInPanelText;
    /** "Name, year" for a quote, "Source, year" for a fact. */
    attribution?: string;
    /** Where it was checked, for the review. */
    source: string;
};

/** The item keys under `shell.sign-in:panel.items`. */
export type SignInPanelText =
    | 'alan-kay'
    | 'ada-lovelace'
    | 'grace-hopper'
    | 'marie-curie'
    | 'arthur-c-clarke'
    | 'isaac-newton'
    | 'william-gibson'
    | 'andrew-ng'
    | 'gallup-ai-at-work'
    | 'work-trend-use'
    | 'work-trend-own-tools'
    | 'pew-share-of-work'
    | 'fed-work-use'
    | 'census-firm-size';

export const SIGN_IN_PANEL_ITEMS: readonly SignInPanelItem[] = [
    {
        kind: 'quote',
        text: 'alan-kay',
        attribution: 'Alan Kay, 1971',
        source: 'https://quoteinvestigator.com/2012/09/27/invent-the-future/',
    },
    {
        kind: 'quote',
        text: 'ada-lovelace',
        attribution: 'Ada Lovelace, 1843',
        source: 'https://www.fourmilab.ch/babbage/sketch.html',
    },
    {
        kind: 'quote',
        text: 'grace-hopper',
        attribution: 'Grace Hopper, 1987',
        source: 'https://en.wikiquote.org/wiki/Grace_Hopper',
    },
    {
        kind: 'quote',
        text: 'marie-curie',
        attribution: 'Marie Curie, 1894',
        source: 'https://en.wikiquote.org/wiki/Marie_Curie',
    },
    {
        kind: 'quote',
        text: 'arthur-c-clarke',
        attribution: 'Arthur C. Clarke, 1973',
        source: 'https://en.wikiquote.org/wiki/Arthur_C._Clarke',
    },
    {
        kind: 'quote',
        text: 'isaac-newton',
        attribution: 'Isaac Newton, 1676',
        source: 'https://en.wikiquote.org/wiki/Isaac_Newton',
    },
    {
        kind: 'quote',
        text: 'william-gibson',
        attribution: 'William Gibson, 1999',
        source: 'https://quoteinvestigator.com/2012/01/24/future-has-arrived/',
    },
    {
        kind: 'quote',
        text: 'andrew-ng',
        attribution: 'Andrew Ng, 2017',
        source: 'https://www.gsb.stanford.edu/insights/andrew-ng-why-ai-new-electricity',
    },
    {
        kind: 'fact',
        text: 'gallup-ai-at-work',
        attribution: 'Gallup, 2026',
        source: 'https://www.gallup.com/699797/indicator-artificial-intelligence.aspx',
    },
    {
        kind: 'fact',
        text: 'work-trend-use',
        attribution: 'Microsoft and LinkedIn Work Trend Index, 2024',
        source: 'https://www.microsoft.com/en-us/worklab/work-trend-index/ai-at-work-is-here-now-comes-the-hard-part',
    },
    {
        kind: 'fact',
        text: 'work-trend-own-tools',
        attribution: 'Microsoft and LinkedIn Work Trend Index, 2024',
        source: 'https://www.microsoft.com/en-us/worklab/work-trend-index/ai-at-work-is-here-now-comes-the-hard-part',
    },
    {
        kind: 'fact',
        text: 'pew-share-of-work',
        attribution: 'Pew Research Center, 2024',
        source: 'https://www.pewresearch.org/social-trends/2025/02/25/u-s-workers-are-more-worried-than-hopeful-about-future-ai-use-in-the-workplace/',
    },
    {
        kind: 'fact',
        text: 'fed-work-use',
        attribution: 'Federal Reserve, 2026',
        source: 'https://www.federalreserve.gov/econres/notes/feds-notes/monitoring-ai-adoption-in-the-u-s-economy-accessible-20260403.htm',
    },
    {
        kind: 'fact',
        text: 'census-firm-size',
        attribution: 'US Census Bureau, 2026',
        source: 'https://census.gov/library/stories/2026/05/ai-use-businesses.html',
    },
];

/** One item, for `random` in [0, 1). */
export function pickSignInPanelItem(
    items: readonly SignInPanelItem[] = SIGN_IN_PANEL_ITEMS,
    random = Math.random(),
): SignInPanelItem | undefined {
    return items[Math.floor(random * items.length)];
}
