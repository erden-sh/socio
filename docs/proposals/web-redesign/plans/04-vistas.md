# Development plan 4 · Adoption across all web views

**Outcome.** Each family adopts the shared base and is inventoried with evidence per flow.

**Architecture.** Work in batches of modules while keeping routes, data contracts and permissions. Reuse the gallery, the shell and the patterns validated in People. Keep specialized styles inside the module that needs them.

**Stack.** React Router SSR, Tailwind, shadcn/Radix, Vitest and Playwright.

[Adoption PRD](../04-vistas.md) · [Pilot plan](03-shell-people.md)

## Shared conditions

Start after the base and the pilot are delivered. Each batch produces a reviewable change in the product. If a requested view needs a new composition, prepare the three HTML options first. Use fictitious data. Route tests for client and server go in `tests/integration/`.

Review a public link and returning to a session (4.1), a draft with streaming or a reconnect (4.2), unsaved changes and read permission (4.3), a reloaded iframe and keyboard dragging (4.4), and administration filters or actions (4.5). Use the shared set of checks at the end of each batch.

## 4.0 · Baseline and coverage record · VI-06

**Files.** Evaluate `packages/client/src/routes.ts` and `packages/client/src/modules/routes.ts`. Review `artifacts/web-redesign/catalogo.md`. Create `docs/proposals/web-redesign/cobertura.md` when carrying out this plan.

- [ ] Update the catalog from HEAD and classify routes, tabs, panels and errors into the five families. People and the shell are recorded with the evidence from plan 3.
- [ ] Take baseline screenshots for one sample per family in light and dark, at 390 px and on desktop. Use fixtures with each batch's edge cases.
- [ ] For each surface, store the entry point, role, state, evidence, test and exception if any. Link its issues and commits following the repository's rule.

## 4.1 · Entry and support · VI-01

**Files.** `packages/client/src/shell/{Home,SignIn,HelpMenu}.tsx`, `packages/client/src/modules/{onboarding,docs,whats-new}/`, `packages/client/src/views/` for connection, recovery, devices, releases and error.

- [ ] Test direct links with and without a session, recovery, consents, first use and 404 in the fixture. Add one sample of public Docs and another with a session.
- [ ] Apply the base's navigation, forms, notices, versions and reading layout. Keep the boundary between Docs and the shell, and keep controls in focus order.
- [ ] Run the `routes`, `releases` and `whats-new` scenarios and the Docs and access cases of `tests/integration/ssr-document.test.ts` with `pnpm test --project mixed`. Record screenshots and links.

## 4.2 · Conversation and execution · VI-02

**Files.** `packages/client/src/modules/{chat,rooms,ask,voice,computers,coding,runs,approvals,activity}/`, `packages/client/src/shell/DotPanel.tsx` and `packages/client/src/views/ChatViews.tsx`.

- [ ] Record a draft, long streaming, a pending approval, a lost connection, tool results, a room and call mode. Keep the test model fixture for streaming.
- [ ] Redesign the transcript and composer first. Then apply the form, detail and live-state patterns to panels, coding sessions, Runs, Activity and Approvals. Keep the streaming and scroll controls available during the appearance change.
- [ ] Run the `chat`, `tabs`, `routes` and `mobile-fit` scenarios in `scripts/ui-smoke.mjs`. Record manual tests for calls, the remote panel and errors the fixture doesn't produce.

## 4.3 · Content and data · VI-03

**Files.** `packages/client/src/modules/{spaces,pages,dataspace,media,learning,memories}/`, `packages/client/src/views/DatasetViewDisplay.tsx` and the editor CSS.

- [ ] Test library/reader/editor, page links, the unsaved state, a dataset with a wide table, Media with no items, a restricted-access Space and editor coverage on mobile.
- [ ] Apply headers, collections and detail to Spaces, Datasets and Media. Review covers, editor toolbars and embedded blocks with realistic content. Adopt list and reading states in Learning and Memories.
- [ ] Run the `covers`, `links`, `search`, `views`, `data`, `media` and `learning` scenarios. Verify saving and returning by link before closing.

## 4.4 · Work management · VI-04

**Files.** `packages/client/src/modules/{issues,schedules,apps,plugins}/`, `packages/client/src/plugins/{calendar,planner}/` and `packages/plugin-ui/src/` for its own surfaces.

- [ ] Test the board and detail, updating a schedule, a touch menu, App access by role and a plugin opened from a deep link. Verify that the scheme is sent again after a reload.
- [ ] Adapt Issues and Schedules to the shared grid and detail. Adopt the shell and controls in Apps, Plugins, Calendar and Planner. Record the style boundary with the hosted document.
- [ ] Run the `issues`, `schedules`, `routes` and `mobile-fit` scenarios. Run `pnpm test --project client packages/client/tests/plugin-ui-bridge.test.ts`. Verify board interaction with the keyboard and mobile scrolling by hand.

## 4.5 · Administration · VI-05

**Files.** `packages/client/src/modules/{settings,dots,agents,operator,operations}/` and `packages/client/src/components/charts/`.

- [ ] Test a form with unsaved changes, a state locked by role, long values, Operations filters and a chart's detail in both palettes. Record back navigation that keeps the filters.
- [ ] Apply the shared forms, indicators, table and detail. Use Quick actions and Access review where actions or facts are already available. Keep sensitive controls in the existing flow.
- [ ] Run the `operator`, `operations`, `operations-access`, `ops-activity` and `ops-knowledge` scenarios. Test Settings routes with a member and an administrator, and record the cases gated by flags.

## 4.6 · Coverage and CSS close-out · VI-06

**Files.** Review `packages/client/src/{globals.css,style.css,styles/legacy-dark.css,styles/legacy-reset.css}`, module stylesheets and `docs/proposals/web-redesign/cobertura.md`.

- [ ] Compare coverage with the current routes and entry points. Resolve open items in states, permissions and access points that come up in the comparison.
- [ ] Retire inherited rules once it is verified they have no consumers left. If `style.css` is edited, regenerate the dark file with `pnpm test --project mixed tests/integration/legacy-dark.test.ts -u` and review the result.
- [ ] Repeat the gallery, contrast, navigation and SSR checks, plus `node apps/mobile/scripts/generate-theme.mts --check`. Close with `pnpm run check:cached`, `pnpm run test:cached` and `pnpm run build` and attach the results to the coverage record.
