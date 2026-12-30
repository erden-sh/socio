# @socio/plugin-ui

Shared UI for Socio plugin apps. The social-strategy planner is the first
consumer. A second plugin imports this package and keeps its own data,
time zone, and actions.

The package is source-only. Socio builds it with the plugin's Vite bundle.
It is not published.

## Add it to a plugin

In the Socio repo the package is already a workspace member. Depend on it
from the root `package.json`:

```json
"@socio/plugin-ui": "workspace:*"
```

A plugin bundle has to resolve two things this package imports:

1. **`@` → Socio's client.** Components use `@/components/ui/*` and
   `@/lib/utils` (the same shadcn set and `cn` helper as the workspace).
   `scripts/build-planner-ui.mjs` sets that alias. Copy it into the new
   plugin's Vite config.
2. **Tailwind scans this package.** `packages/client/src/globals.css` includes
   `@source "../../plugin-ui"`. Import that stylesheet from the
   plugin entry so the class names here are generated. Also import the
   page CSS:

```tsx
import '../../globals.css';
import '@socio/plugin-ui/plugin.css';
import '@socio/plugin-ui/preview.css';
```

`preview.css` is only needed when the page renders `PreviewCard`.

The calendar and the editor say a few words of their own (the agenda's
Add, Nothing scheduled and All day, a month's "3 more" and its arrows,
the account picker's Account, All and "+2", the editor's Preview). They
come from the `plugin-ui` namespace of `@socio/i18n`. Under the
workspace's i18next instance they are in the reader's language. In a
plugin's frame, which has none, they are the en-US source strings,
imported from `@socio/i18n/locales/en-US/plugin-ui.json`, so the
plugin's Vite config also aliases `@socio/i18n/locales` and `@socio/i18n`
to their source, as `scripts/build-planner-ui.mjs` does. A label prop
(`addLabel`, `emptyLabel`, `label`) still wins over the default, so a
plugin can pass its own words in its own language.
`usePluginUiText()` gives a component of the plugin the same `t` for
these words.

## Bridge and theme

The host iframe sets `<meta name="socio-parent" content="https://…">`.
Call this once, before `createRoot`:

```tsx
import { installPluginBridge } from '@socio/plugin-ui';

installPluginBridge();
```

That posts `{ v: 1, source: 'socio-plugin', type: 'ready' }` and follows
what the host sends back, after every `ready` and on every change:

- `theme` (`light` or `dark`) toggles the `dark` class and `color-scheme`
  on `<html>`;
- `palette` (`themeId`: `socio`, `erden`, `erden-glass`, `plum`, …, the
  workspace's palette for the person) sets `data-theme` on `<html>`.

With the client's `globals.css` imported (below), every palette is already
in the bundle, so the page takes the workspace's colors, light or dark.
`applyPluginTheme` and `applyPluginPalette` are exported for a page that
wants to apply them itself. A plugin built against an older copy of this
package ignores `palette` and keeps following `theme`; rebuild it to get
palettes. `plugin.css` also gives the page a thin scrollbar, as the
workspace's main content area has. The
message schema stays in `packages/shared/src/plugins/plugins.ts`. This client imports those
parsers so a plugin cannot drift from the host.

Open a link through the host. When the page is not embedded, `openInHost`
returns false and the anchor navigates on its own. The host opens a link
the manifest's `bridge.open` lists at once. With `bridge.openAnyHttps: true`
it opens any other https link after the person confirms it in a dialog
the workspace draws ("Open docs.example.com in a new tab?"); without it,
or for another scheme (`http:`, `javascript:`, `data:`, `blob:`, `file:`),
nothing opens. The sandbox has no `allow-popups`, so `target="_blank"`
alone never opens from the frame:

```tsx
import { openInHost } from '@socio/plugin-ui';

<a
    href={url}
    target="_blank"
    rel="noopener noreferrer"
    onClick={(event) => {
        if (openInHost(url)) event.preventDefault();
    }}
>
    Open
</a>;
```

Settings pages. A page that needs a workspace setting turned on can send
the person there, in the same tab:
`openWorkspaceSettings('/settings/coding')`. Only the pages in
`PLUGIN_SETTINGS_PATHS` (`/settings/coding`, `/settings/inference`,
`/settings/operator`) can be sent. The workspace always goes there, and
the page decides whether the person may see it; anyone else is sent on as
for any link. It never answers, and returns false when the page is not
embedded.

Deep links (CB-446). With `bridge.routes: true` in the manifest, the
workspace address mirrors the app's own route exactly:
`/plugins/<id>/events/42?tab=a#b` is the app's `/events/42?tab=a#b`.
`installPluginBridge()` reports the route by itself, now and after every
location change; nothing else is needed. The app answers any path at its
origin. When the workspace sends the open app somewhere (a link into it,
or Back), the default replaces the page's URL and dispatches `popstate`
for the app's router; pass `onGoTo` to do it yourself:

```tsx
import { installPluginBridge } from '@socio/plugin-ui';

installPluginBridge({
    onGoTo: ({ path, query, hash }) => router.navigate(`${path}${query}${hash}`, { replace: true }),
});
```

An app whose URL never changes (a memory router) can tell the host
instead: `navigateInHost('/events/42?tab=a', { replace: true })`.

A page the manifest gives to the workspace (`pages`, factory-292) isn't
the app's: at that path the workspace draws the plugin's own dataset view
in place of the frame. Navigating there from the app (a link, a route
report or `navigateInHost`) leaves the frame; the app needs no code for
it. See docs/PLUGINS.md, "Pages that show a dataset view".

## Workspace data

With `bridge.query: true` in the manifest, the page can read workspace
data for the person using it: the datasets the manifest binds, and those
the person shared with the plugin. The workspace page runs the query on
the person's session; see docs/PLUGINS.md, "Plugin page queries".

```tsx
import { PluginQueryError, queryHost } from '@socio/plugin-ui';

try {
    const result = await queryHost({ kind: 'spec', spec });
} catch (error) {
    if (error instanceof PluginQueryError) show(error.code, error.message);
}
```

To ask the person for a dataset of theirs, `requestDataset` opens a
picker the workspace draws, listing only the datasets the person may
share. Nothing is shared unless they pick one; the share is read-only and
they can stop it from the dataset's page. It resolves with `{ id, name }`,
or `null` when the person cancels; see docs/PLUGINS.md, "Asking for a
dataset".

```tsx
import { requestDataset } from '@socio/plugin-ui';

const picked = await requestDataset({ need: 'Charts read the dataset you pick.' });
if (picked) {
    const result = await queryHost({ kind: 'spec', spec: { ...spec, source: { dataset: picked.id, table } } });
}
```

A whole dashboard is one component: `Dashboard` from
`@socio/plugin-ui/blocks` runs a dashboard definition (the format the
workspace's Dashboards page saves) through `queryHost` and draws it with
the workspace's own blocks: tiles, charts, tables with row details,
checks and text. It runs again when the definition or `params` change.
A table's row opens as of when the table was read, where the workspace
takes that moment (its run says `rowsAsRead`); one read more than seven
days ago is read again first.

```tsx
import { Dashboard } from '@socio/plugin-ui/blocks';

export function SalesPage({ channel }: { channel: string }) {
    return <Dashboard definition={salesDashboard} params={{ channel }} />;
}
```

Pass `run` (a `DashboardRunner`: `run` and `detail`) to run it some other
way; the workspace runs its saved dashboards through its own routes.

## Page shell

```tsx
import { PluginPage } from '@socio/plugin-ui';

export function App() {
    return <PluginPage>{/* your screens */}</PluginPage>;
}
```

## Calendar

Map your rows to `CalendarEvent` (`id`, `title`, `start` as UTC
milliseconds, `color`, and optional `hint`, `detail`, `meta`). Pass a
`CalendarTime` for the zone you use. The planner's New York helpers stay
in `packages/client/src/plugins/planner/dates.ts`, which is not in this
package.

An event may also have `end` (UTC milliseconds, exclusive) and `allDay`:

- Without `end`, an event is a point in time: a `BLOCK_MINUTES` block on
  its start day (the planner's posts).
- With `end`, its week block is as tall as it lasts (at least
  `MIN_BLOCK_MINUTES`, clipped at midnight of its start day), overlap
  columns use the real end, and the month and agenda views show it on
  every day it covers.
- `allDay` events sit in an "All day" row under the week's day headers
  and show no clock time. Pass `end` as midnight after the last day.

```tsx
import { Calendar, type CalendarEvent, type CalendarTime } from '@socio/plugin-ui';

<Calendar
    view="week"
    anchor={anchor}
    todayKey={time.dayKey(Date.now())}
    keys={time.weekKeys(anchor)}
    events={events}
    now={Date.now()}
    variant="colored"
    time={time}
    onOpen={(event) => {
        /* look the row up by event.id */
    }}
    onMove={(event, day, hour, minute) => {
        /* hour and minute are set when the drop landed on the week grid */
    }}
    onCreate={(day, hour, minute) => {}}
/>;
```

`variant` is `'colored'` or `'dot'`. `AvatarFilter` is the single-select
account menu. `AvatarChoices` is the radio row of avatars. `MiniMonth`
sits beside the grid. `markedDayKeys(starts, time)` builds the dots.

Drag-and-drop is pointer-based. A drop on the week grid reports a
15-minute slot. A drop on the month or agenda reports the day only.

## Editor and preview

`EditorShell` is the dialog: title, optional account row, the editor
column, the preview column, and a footer. Your plugin owns the draft and
the save request. Pass those as `editor`, `accounts`, `preview`, and
`footer`.

`PreviewCard` is the card frame (avatar, name, handle, time, action
icons). Put your text in `children`. For an X-style body, use the
`tweet-text` and `tweet-link` classes from `preview.css`.

## Catalog cards

`AppCard`, `AppDetail`, `ScreenshotFrame`, `InstalledCard`, and
`CatalogEmpty` are the app-store pieces. The host
Plugins page (`packages/client/src/modules/plugins/PluginsPage.tsx`) keeps search,
install, enable, and scale, and passes icons and actions into these
cards. A plugin can use the same cards for its own catalog-style list.

The cards' own words (`AppCard`'s Installed, Not installed and Details,
`AppDetail`'s Back, Manage, Install, Screenshots and Permissions) are
English unless you pass `labels` (`AppCardLabels`, `AppDetailLabels`).
The host page passes its own, in the reader's language. `ScreenshotFrame`,
`InstalledCard` and `CatalogEmpty` show only the text you give them.
