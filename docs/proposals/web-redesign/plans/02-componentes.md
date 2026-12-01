# Development plan 2 · Component foundation

**Outcome.** An isolated gallery that renders the 25 real primitive families and serves to validate Socio's patterns.

**Architecture.** The existing primitives keep Radix, CVA and `data-slot`. They rest on the semantic appearance contract. A local Vite entry renders reproducible examples and stays outside the production routes.

**Stack.** React, Vite, Tailwind 4, Radix, CVA, Vitest and Playwright.

[Components PRD](../02-componentes.md) · [Appearance plan](01-apariencia.md)

## Shared conditions

Use the theme contract from 1.1. Keep signatures, roles, events, focus and keyboard behavior. View styles can adopt the new base incrementally. The visual review starts from the 1.0 HTML gallery. Keep one commit per verifiable batch.

The approved People Desk prototype is the visual reference for Erden Glass. The gallery brings the real primitives together in a sample directory to check the bar's lit edge, the navigation and action capsules, the solid panels and the selection treatment in light and dark.

Review zoom and long strings (2.1), invalid input and a disabled field (2.2), a theme change with an overlay open (2.3), focus when closing or filtering out a result (2.3 and 2.4) and incomplete panel data (2.4).

## 2.1 · Gallery with the real primitives · UI-01, UI-03

**Files.** Create `scripts/component-gallery/index.html`, `scripts/component-gallery/main.tsx`, `scripts/component-gallery/vite.config.ts` and `scripts/check-component-gallery.mjs`.

- [x] Define examples with accessible names per family. Include a theme sample, a form and a table before adding the rest.
- [x] Resolve `@` to the client code and load the production CSS in the entry. Use ThemeProvider to apply `data-theme`, `data-scheme` and the system mode. Use fictitious data.
- [x] Start it with `pnpm exec vite scripts/component-gallery --config scripts/component-gallery/vite.config.ts --host 127.0.0.1 --port 4400`. Run `node scripts/check-component-gallery.mjs http://127.0.0.1:4400`. The script must detect horizontal page overflow at 390 px and confirm seven palettes and two schemes.
- [x] Add the 25 families from the PRD table and verify that the production build doesn't include the gallery entry.

## 2.2 · Controls, states and surfaces · UI-02 to UI-04

First batch verified in Chromium. Button, Input and Badge show a solid focus indicator. Button limits its transition to the properties that change, and Skeleton respects reduced motion. Destructive badges use their palette's color pair.

**Files.** Modify `packages/client/src/globals.css`, `packages/client/src/style.css`, `packages/client/src/components/form-fields.tsx` and `packages/client/src/components/ui/` batch by batch. Add the relevant checks to the gallery script and to the existing contrast test.

- [x] Make the contrast check cover primary and destructive action states, focus, invalid fields and informational badges per scheme. Separate the disabled state from the focus indicator.
- [x] Adjust Button, Input, Badge, Skeleton and Card. Treat native and styled controls as one family. Then adjust Textarea, Select, Checkbox, Switch, Avatar, Table, ScrollArea, Separator and Toaster. Keep the density variants as the flow's choice.
- [x] Review the contrast of pairs and of loading/error states. Confirm that an invalid control is understood from its message and that a blocked one keeps its reason visible when the flow requires it.
- [x] Run `pnpm test --project client packages/client/tests/theme-contrast.test.ts` and the gallery check. If an inherited rule changes, regenerate its equivalent with the existing test and review the diff.

## 2.3 · Navigation, overlays and microinteractions · UI-03, UI-04, UI-06

**Files.** Modify `packages/client/src/components/ui/{breadcrumb,sidebar,tabs,collapsible,command,alert-dialog,dialog,dropdown-menu,popover,sheet,tooltip}.tsx`. Reuse `packages/client/src/components/ui/return-focus.ts`. Extend `scripts/check-component-gallery.mjs`.

- [x] Test opening by keyboard, Escape, focus restoration, overlay continuity when the scheme changes and a long layout at 390 px. Test the solid surface with the available system preferences.
- [x] Apply surface and motion tokens to enter, state-change and close transitions. Keep the transition local to the element, with a reduced-motion map.
- [x] Confirm that the current option can be identified with the keyboard and that overlays without blur are readable over sample content. Save samples of Erden Glass and Socio in light and dark and run the check on the other palettes.

## 2.4 · Composite patterns · UI-05

**Files.** The Quick actions and Access review patterns live in `@erden-sh/ui`. The gallery demonstrates them with fictitious data. Review `WorkspacePage`, `DataGrid` and `InfiniteList` when applying them in views.

**Contract.** `QuickActions` groups the actions the view supplies and lets you search them with the keyboard. `AccessReview` presents the content and the `loading`, `ready`, `partial` and `error` states. The view supplies the text, the data and the actions its permissions allow.

- [ ] Test a responsive directory, a form, contextual detail and empty, partial and error panels. Review focus when an action disappears on filtering or the displayed data changes.
- [ ] Adjust page structure and the responsive table. Build both panels with fictitious examples. The API allows using existing links and buttons.
- [ ] Run the gallery matrix and `pnpm run check:cached`, `pnpm run test:cached` and `pnpm run build`. Record which variants were validated before moving on to the shell.

## 2.5 · Distribution

`@erden-sh/ui` publishes the components, the patterns and the stylesheet for React 19. The gallery imports the package's API. The client keeps its import points and applies Socio's preferences to the theme.
