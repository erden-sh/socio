# Development plan 1 · Appearance and themes

**Outcome.** An initial HTML gallery and seven themes applied by SSR, with personal and company preferences.

**Architecture.** Share the registry and the resolution in `@socio/shared`. Store the optional fields with the existing settings. Keep per-theme styles in separate CSS files and ship the lightweight tokens with the base.

**Stack.** React Router SSR, TypeScript, Zod, Hono, Tailwind 4, SQLite, Vitest and Playwright.

[Appearance PRD](../01-apariencia.md) · [Program](../../WEB-REDESIGN.md)

## Shared conditions

Keep existing routes, the personalized HTML cache, CSP and the plugin channel formats. Use the repository's Node. Keep changes and checks in one commit per task, or per pair of tasks that must build together. The new folder names in this plan are implementation proposals.

Pay special attention to five cases. Retired IDs (1.1), concurrent saves of different fields (1.2), switching accounts in one tab (1.3), save rollback and polling (1.4), a reloaded iframe and native output (1.5).

## 1.0 · Initial HTML gallery

**Files.** Create `artifacts/web-redesign/component-gallery.html`. Use the values from the prototype `artifacts/people-design/people-desk-palettes.html` as a reference.

- [x] Build a local test page with Button, Input, Badge, Skeleton, a table and a menu. Show default, focus, error and loading. Apply Socio's current tokens and the prototype's material.
- [x] Add the shared palette and mode picker. Compare Erden Glass and Socio in light and dark. Go through the other five palettes with the same pieces.
- [x] Test desktop, 390 px, keyboard and the opaque fallback. Record visual decisions before applying the base to the product routes.

## 1.1 · Registry and CSS contract · AP-01, AP-06

**Files.** Create `packages/shared/src/settings/appearance.ts`, `packages/client/src/styles/themes/` with one CSS file per ID, and `tests/appearance-resolution.test.ts`. Modify `packages/client/src/globals.css` and `packages/client/tests/theme-contrast.test.ts`.

**Contract.** `THEME_IDS`, `COLOR_MODES`, `ThemeId`, `ColorMode`, `DEFAULT_THEME_ID = 'erden-glass'` and `resolveAppearance(input: { personalThemeId?: unknown; defaultThemeId?: unknown; colorMode?: unknown }): ResolvedAppearance`. `ResolvedAppearance` has `themeId: ThemeId` and `colorMode: ColorMode`. `COLOR_MODES = ['light', 'dark', 'system']`.

- [x] Test the full precedence, a null value, an unknown stored ID, an unknown mode and a registry with no duplicate IDs. For the themes, test the text, action and control pairs in each scheme.
- [x] Run `pnpm test --project server tests/appearance-resolution.test.ts` and `pnpm test --project client packages/client/tests/theme-contrast.test.ts`. The new cases must fail before implementing.
- [x] Implement the pure resolution and a stable manifest. Define layers with `data-theme` and `data-scheme`. Reuse `@theme inline`. Keep the base blocks that Mobile reads in `globals.css` and that Socio uses as the compatibility palette.
- [x] Repeat the tests and check all 14 combinations. Measure the appearance rules in the compiled initial CSS. Leaving them out of the same file saves 1,885 bytes gzipped.

## 1.2 · Persistence and validation · AP-02 to AP-04

**Files.** Modify `packages/shared/src/types.ts`, `packages/shared/src/voice/dictation.ts`, `src/server/composition/http/settings.ts`, `src/server/live/views/state.ts` and `src/server/workspace/workspace-routes.ts`. Review `src/server/settings/workspace-settings.ts`, `src/server/workspace/people.ts` and `src/server/workspace/views.ts`. Extend the permissions and settings test in `tests/branding.test.ts`.

**Contract.** `Settings.defaultThemeId?: ThemeId | null`. `UserPreferences.themeId?: ThemeId | null` and `UserPreferences.colorMode?: ColorMode`. An omitted field keeps its value. `null` for a theme removes the explicit choice. For the mode, `system` returns to the automatic value.

- [x] Test a valid PATCH, an invalid ID or mode with 400, a company write by a member with 403, an attempt to edit another user, restoring with `null`, and writes of different fields that preserve notifications, dictation and branding.
- [x] Run `pnpm test --project server tests/branding.test.ts` and confirm the new cases fail.
- [x] Add the fields to the schemas and to the already serialized state. Keep the partial JSON update and the existing counters. Reuse the registry validators for writes, leaving the resolution tolerant when reading old records.
- [x] Repeat the server test. Confirm that objects saved before the change are still valid.

## 1.3 · First render and session · AP-03, AP-05

**Files.** Modify `packages/shared/src/web/web.ts`, `src/server/composition/http/web.ts`, `src/server/web/services.ts`, `packages/client/src/root.tsx`, `public/theme-init.js`, `packages/client/src/shell/theme.tsx`, `packages/client/src/shell/App.tsx` and `tests/integration/ssr-document.test.ts`. Extend the `shell` scenario in `scripts/ui-smoke.mjs`.

**Contract.** `WebServices.appearance(): Promise<ResolvedAppearance>`, memoized per request. The document emits `data-theme` and `data-color-mode`. It applies `data-scheme="light|dark"`, the `.light/.dark` class and `color-scheme`. The shape of `useThemeChoice()` stays the same for its consumers.

- [x] Test SSR HTML for inheritance, override, a public Doc, a route opened from a link and a signed-out session. Verify that the selection belongs to the session and that the script still comes first under CSP. Add a browser with a changing OS mode and two sessions in the same context.
- [x] Run `pnpm test --project mixed tests/integration/ssr-document.test.ts tests/integration/security-headers.test.ts` and confirm the expected failure.
- [x] Share the memoized identity. Pass `userServices` a narrow read of preferences from `LegacyWorkspace` in the HTTP composition. Read only settings and preferences for the confirmed identity. Expose only the resolved appearance. Apply an explicit scheme from SSR. For `system`, the script and the provider follow `matchMedia`. Read the browser's earlier mode only for the signed-out context. Coordinate session changes with the shell's revalidation.
- [x] Repeat the SSR and CSP tests. Check the built app in Chromium with two test sessions, a reload without the client and a live theme change.

## 1.4 · Controls and live updates · AP-02 to AP-04

**Files.** Modify `packages/client/src/modules/settings/AccountSettings.tsx`, `packages/client/src/modules/settings/WorkspaceSettings.tsx`, `packages/client/src/shell/theme.tsx`, `packages/client/src/shell/App.tsx` and the current consumers of the mode. Create `packages/client/tests/appearance-controls.test.tsx`.

- [x] Test that Cancel or a rejection keeps the confirmed value, that a second save ends at the last value chosen, that reset goes back to inheriting, and that an administrative change reaches the inheriting account without changing another account's override.
- [x] Run `pnpm test --project client packages/client/tests/appearance-controls.test.tsx` and confirm the initial failure.
- [x] Add both pickers to the existing sections, reusing the current primitives. Use a partial PATCH with sequential saves from each picker. Confirm the value with the response or a revalidated read. Share the poll's information and keep an older read from overwriting a confirmed save.
- [x] Repeat the test. Check with two tabs and two roles in the fixture. Record the result and the visible error state.

## 1.5 · Material and compatibility · AP-06, AP-07

**Files.** Review `packages/client/src/globals.css`, `packages/client/src/modules/plugins/PluginFrame.tsx`, `packages/plugin-ui/src/bridge.tsx`, `packages/client/tests/plugin-ui-bridge.test.ts`, `apps/mobile/scripts/generate-theme.mts` and `tests/integration/legacy-dark.test.ts`.

- [x] Add coverage for `theme` with each iframe `ready` and scheme changes. Save samples of solid and translucent material with increased contrast, reduced transparency and forced colors.
- [x] Keep the existing `light|dark` message and verify the second `ready` before closing the case. Expose material tokens and their fallback for the pieces of deliverable 2.
- [x] Run `pnpm test --project client packages/client/tests/plugin-ui-bridge.test.ts packages/client/tests/theme-contrast.test.ts`, `pnpm test --project mixed tests/integration/legacy-dark.test.ts` and `node apps/mobile/scripts/generate-theme.mts --check`.
- [ ] Review the changes together with the PRD and pass `pnpm run check:cached`, `pnpm run test:cached` and `pnpm run build` before closing the deliverable.
