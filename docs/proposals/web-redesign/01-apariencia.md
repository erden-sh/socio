# PRD 1 · Appearance and themes

Proposal for review · [Program](../WEB-REDESIGN.md) · [Plan](plans/01-apariencia.md)

## Outcome

A person can use their company's appearance or choose their own and find it again when they sign back in. An administrator can set the appearance their company inherits. The product starts with **Socio**, the classic look, and initially follows the system color mode. Erden Glass and the other palettes are opt-in.

The change can be shown from a local HTML gallery before new pieces are integrated into the product. The gallery compares the same controls across themes and is the place to tune the palettes.

## Behavior

| ID    | Requirement                                                                                                                                                                                                                                                                                                        |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AP-01 | Seven themes with a stable ID: Socio (`socio`), People desk · Indigo (`indigo`), Erden (`erden`), Erden Glass (`erden-glass`), Cobalt & Ice (`cobalt`), Plum & Smoke (`plum`) and Clay & Graphite (`clay`). Each one covers light and dark.                                                                        |
| AP-02 | The effective theme resolves in the order personal, company, product. The personal picker offers **Use company theme** and shows which one is inherited. The company setting offers **Use Socio default theme**. The shared appearance is set per workspace.                                                       |
| AP-03 | Light, dark and system are an independent personal preference. Changing the palette keeps that value. The choice made with a session persists on the server across browsers. The mode saved in the browser before stays available outside a session. In a session, an account with no saved mode starts at system. |
| AP-04 | A personal or company change shows up when it is saved. Clients that are already open receive it through the workspace's synced views. Company changes affect those who inherit. A save error shows in the control, keeps the last confirmed value and allows a retry.                                             |
| AP-05 | The first render uses the effective theme and resolves the mode before painting. Opening a link, reloading, signing out or switching accounts keeps the appearance that fits the context. Public pages of that installation can inherit the company palette using only its public ID.                              |
| AP-06 | Themes share color roles and states. The Erden Glass variant uses translucency for navigation and floating controls when the background allows it. Body text, grids and reviews use solid surfaces. Reduced transparency, unavailable blur and forced colors have readable fallbacks.                              |
| AP-07 | Native mobile keeps its generated output. The plugin iframe still receives light or dark, also on reload. Embedded Calendar, Docs and overlay portals are checked with the theme of the document hosting them.                                                                                                     |

The initial catalog is a curated set. Free color editing, an administrator locking the personal theme and palettes for the mobile client are out of scope for this deliverable. [Local reference prototype](../WEB-REDESIGN.md#decisions-proposed-for-review)

## Implementation options

**CSS files per theme and a shared critical bundle.** A palette holds semantic pairs and material properties. Tailwind exposes a single set of classes, and the document decides which values apply. This is the proposed option for seven palettes of small values and switching without waiting. Record the compressed CSS delta and verify that switching between palettes downloads no extra CSS or JavaScript.

**Active file served separately.** The SSR HTML links only the CSS for the selected theme. Switching requires downloading the next file and keeping the previous one until it is available. This option is worth evaluating for large assets or if the initial measurement shows a meaningful cost. [shadcn/ui themes](https://ui.shadcn.com/docs/theming), [Tailwind variables](https://tailwindcss.com/docs/theme#referencing-other-variables), [CSS splitting in Vite](https://vite.dev/guide/features.html#css-code-splitting)

## Acceptance

- A seven-theme by two-mode matrix with readable text, primary action, focus, status and canvas pairs. Material is checked over real backgrounds. [WCAG 2.2](https://www.w3.org/TR/WCAG22/), [Apple materials](https://developer.apple.com/design/human-interface-guidelines/materials)
- New account, existing account, two accounts in one tab, administrator and member. Verify selection, restoring, rejection of an invalid ID, access requirements, save errors and concurrent updates to other preferences.
- First HTML and first paint verified. Another account's palette stays out of the HTML. An open edit keeps its input, panel and focus when the theme changes.
- The mobile generator and CSP pass their tests. Test that an iframe opened in dark mode receives the scheme again after its second `ready`. [Existing failure CB-419](https://brain.ingenioventures.com/issues/CB-419)
