# Development plan 3 · Shell and People Desk

**Outcome.** Global navigation in Socio's language, and People Desk integrated as the pilot directory.

**Architecture.** The shell keeps its registry and the existing slots. People composes DataGrid, QuickActions and AccessReview on the data and permissions its tabs already use. Management flows open from their current handlers.

**Stack.** React Router, TypeScript, Tailwind, Radix, Vitest and Playwright.

[Pilot PRD](../03-shell-people.md) · [Components plan](02-componentes.md)

## Shared conditions

Review the approved gallery and the People Desk prototype. Keep URLs, shortcuts, roles and data. Use fixtures and land each batch in one commit with its verification. Keep the shell and People tests separate because they need different sessions.

Review resizing with a menu open (3.1), a tab or entity from a link that no longer exists (3.2), incomplete Access review coverage (3.3), linking a key without a visible credential (3.3 and 3.4), and focus after Back or a confirmation (3.4).

## 3.1 · Global navigation · PI-01

**Files.** Modify `packages/client/src/shell/{AppShell,AppHeader,CommandPalette}.tsx` and `packages/client/src/components/{app-sidebar,nav-user,nav-spaces,sidebar-nav}.tsx`. Extend the `shell` scenario in `scripts/ui-smoke.mjs`.

- [ ] Before the change, record the expanded and collapsed sidebar, global search, an empty result, the mobile menu and a header with injected actions. Add a check for an open menu when going from mobile to desktop.
- [ ] Apply the base tokens and variants. Preserve the registry, the Ctrl/⌘+K and Ctrl/⌘+B shortcuts on the supported platforms, the breadcrumb and the action slots. Erden Glass lives on the navigation and opening surfaces.
- [ ] Run `node scripts/ui-smoke.mjs --base http://127.0.0.1:4398 --scenario shell`. Compare member and administrator. Verify 390 px with keyboard and touch.

## 3.2 · Directory structure · PI-02, PI-05

**Files.** Modify `packages/client/src/modules/settings/people/{PeopleSection,PeopleList,PersonPage.route}.tsx`, `packages/client/src/modules/settings/SettingsLayout.tsx` where needed, and `packages/client/tests/people-ui.test.tsx`.

- [ ] Test direct loading of each tab, a filter, the mobile view, the canonical profile and a nonexistent account. Test that `?tab=service-accounts&account=<id>` still opens the context when the browser goes back.
- [ ] Compose the directory with DataGrid and the shared structure. Respect names, roles, states, sorting, filters, the row action and links. Keep `/settings/people/:id` and its `access`, `sign-in`, `owns` and `activity` tabs.
- [ ] Run `pnpm test --project client packages/client/tests/people-ui.test.tsx`. Check without Better Auth that tab navigation keeps the current limits.

## 3.3 · Quick actions and Access review · PI-03, PI-04

**Files.** Modify `packages/client/src/modules/settings/people/{PeopleSection,PeopleList,GroupsPanel}.tsx`, `packages/client/src/modules/settings/ServiceAccountsSection.tsx` and `packages/client/tests/people-ui.test.tsx`.

**Contract.** `QuickActions` receives buttons or links from the view. `AccessReview` receives `loading|ready|partial|error` and content. Reuse `stateOf(person)` for invitations and the missing-creator rule in `ServiceAccountsSection` for live keys. Use models the directory has already read.

- [ ] Test that each action opens or focuses the existing flow once, that the cases without Better Auth show only enabled actions, and that it can be closed with the keyboard.
- [ ] Test an expired invitation next to a valid one, a live key with a deactivated creator next to an expired one, and a failed load of accounts. Data that didn't load is reported as partial or error, depending on which source is available.
- [ ] Use InviteDialog, the Groups dialog and the Service accounts form. When the action navigates to another tab, focus its target on mount. Use a single shared read of Service accounts if its information is needed both for review and for the tab. Keep the mutations and their reload.
- [ ] Link each warning to its existing action or canonical context. Keep an account's detail limited to the fields the view already shows. Run `pnpm test --project client packages/client/tests/people-ui.test.tsx`.

## 3.4 · Contextual detail and administration pass · PI-05, PI-06

**Files.** Review `packages/client/src/modules/settings/people/{PersonPage.route,DeactivateDialog,InviteDialog}.tsx`, `packages/client/src/modules/settings/ServiceAccountsSection.tsx`, `packages/client/tests/people-ui.test.tsx`, `tests/people-detail.test.ts` and `scripts/ui-smoke.mjs`.

- [ ] Add cases for focus returning when the detail closes, the row that opened it being gone, role change confirmation, deactivation impact and preserving a key's creator. Test that Back closes or returns to the context the URL determines.
- [ ] Compose the contextual panel with a Sheet or a side region depending on width. Link to the person's full route or the account's tab. Details and actions follow the server's permissions and the minimum information each existing response provides.
- [ ] Run `pnpm test --project client packages/client/tests/people-ui.test.tsx` and `pnpm test --project server tests/people-detail.test.ts`. Run the `people` scenarios with a Better Auth fixture and `shell` with the fixture's credentials, as the header of `scripts/ui-smoke.mjs` describes. Use only a test environment, because the scenario deactivates and reactivates an account.
- [ ] Record a review compared with the prototype, including 390 px and the four Erden Glass/Socio states per scheme. Run `pnpm run check:cached`, `pnpm run test:cached` and `pnpm run build`.
