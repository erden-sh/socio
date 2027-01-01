# Release notes

What changed in Socio, newest first. Each release has a version, its date, a short summary, its highlights and then its full notes. The app shows them under **Release notes** in the account menu.

<!--
How this file is kept (scripts/release.mjs and the app's build read it):

- "## Unreleased" stays at the top. Each change adds one bullet under one of:
    ### Breaking    something stops working as it did: a major release, or a
                    minor one while Socio is before 1.0
    ### New         makes a minor release
    ### Changed     only these three: a patch release
    ### Fixed
    ### Upgrading   migrations, images and settings to apply
  An optional "### Summary" in Unreleased holds the next release's summary
  and highlights, written as a release has them (below).
- Each release, newest first:
    ## v0.5.0 (2026-10-21)

    One or two plain sentences about the release, for people, not jargon.

    - A highlight, three to five of them (CB-146)

    ### New
    …
- `pnpm run release` turns Unreleased into the next release, bumps
  package.json, commits and tags it (deployment/portainer/README.md).
-->

## Unreleased

## v0.81.4 (2027-01-01)

Going to another address while a page is still opening no longer brings you back to the old one, and an open dashboard drops figures of data that was taken back. Compared figures say which days they're compared with, and a month so far can be compared fairly with the month before.

- Going to another address while a page opens no longer brings you back, in Safari and Firefox on a slow connection
- An open dashboard drops figures of data that was taken back
- A compared figure says with which days, and a month so far is compared with as many days of the month before
- A Space's page shows its dashboards and datasets

### Changed

- **Dashboards: a tile says which days it is compared with.** "↑ 8.7% vs Jul 5 – Oct 2" instead of "vs previous" or "vs previous month", so it shows when a month so far stands beside a whole one. Words that a dashboard's author wrote stay, and no figure changes. Where metrics are on, "How it's worked out" names those days too, with their figure.

- **A dashboard over a table can be saved with "compare".** `"compare": "previous"` in a block's query puts each figure beside the one before: for a month so far, as many days of the month before; for the last 90 days, the 90 days before those. `"previous_year"` takes the same dates a year earlier. Until now such a block could only be previewed. Dashboards that name their comparison windows stay as they are.

- **New dashboard starts with a message you can send as it is:** "I'd like a new dashboard. Ask me what it should show." Your socio then asks. It used to start a sentence that you had to finish. If you know what you want, go on typing after it.

- **A socio compares a month so far with as many days of the month before.** Asked for "this month against last month," it used to put the first ten days beside a whole month, which looks like a drop. The whole month is still there for whoever asks for it. No existing dashboard changes.

- **The list of dashboards puts New dashboard first,** before "Advanced: write the definition," and says in plain words what a dashboard holds.

### Fixed

- **A Space's page shows its dashboards and datasets,** each as a link, beside its pages. Before, a Space that held only a dashboard and a dataset said "No pages yet" and nothing else. Everyone sees only what they may open.

- **Going to another address while a page is opening no longer brings you back to the old one.** In Safari and Firefox, that often happened on a slow connection.

- **An open dashboard drops figures of data that was taken back.** Within about half a minute, or at once when someone returns to the tab, those figures leave the page, and so do an open explanation and opened rows. Before, only taking back the whole dashboard did that.

### Upgrading

- Once someone has saved a dashboard with "compare" over a table, don't go back further than v0.81.0. That release opens and runs such a dashboard, but refuses to save or publish it until "compare" is taken out. No migration, and no settings to add or change.
- Metrics and Erden projects are still in development: leave `metrics` and `erden-projects` off.

## v0.81.3 (2026-12-31)

Promoting a mini app never loses its tables, and a dashboard that was taken back disappears from pages that are open. Pages that couldn't finish loading try again by themselves, and dashboards say more clearly which days a figure covers.

- Promoting a mini app never loses its tables
- A dashboard that was taken back disappears from open pages
- A page that couldn't finish loading tries again or says so
- Very large analytical tables open much faster

### Fixed

- **Promoting a mini app never loses its tables.** Its data was taken out of the socio's scratch dataset before the promotion was saved, so a promotion that failed at its last step could leave the tables in a file that no dataset showed. Now they leave only once the new dataset is saved: a promotion that fails changes nothing, and one that a restart interrupts is finished at the next start. Moving large tables no longer holds up everyone else on the server either; for a moment, a change to the dataset they leave is told that it's in use.

- **A dashboard that was taken back disappears from open pages.** Within about half a minute, or at once when someone returns to the tab, they read that it isn't available. It used to stay until the page was refreshed.

- **A page that couldn't finish loading,** for example because the network changed, tries again by itself or says so, with a button. Before, it showed its text, but nothing in it worked until it was reloaded.

- **Very large analytical tables open much faster.** With 6 million made-up rows, a list took 1.3 seconds instead of 10.8. This is for lists without a filter, from about 1.4 million rows; everything else works as before.

- **Deleting a dataset says which dashboards lose their figures,** and taking one out of a Space or moving it asks first. Long dataset names no longer run off the page on a phone.

- **Sharing a dashboard says when some of its viewers are admins who aren't in the Space.** It used to count them without a word. If it was moved from another tab meanwhile, the page says so.

- **A dataset shown in a page no longer says you lack access when it was deleted.** It now says "This data is no longer available, or you don't have access to it." On the web with this release, on the phone with the next app.

- **Pointing at a week on a dashboard names the whole week,** such as "Dec 7 – 13, 2026," and says when only some of its days are counted. It used to name just the first day.

- **Dashboards say "Partial" only when more days are still to come,** such as a month that isn't over. The last 90 days no longer carry it, and a figure doesn't repeat dates that the page already shows above it. On the web with this release, on the phone with the next app.

- **On a phone, tapping a bar in a chart shows its figures** to everyone, below the chart; a second tap closes them. That goes for charts in chat replies, too.

### Upgrading

- Data migration 25 adds one small table, `data_table_moves`, which remembers a promoted app's move of tables until the old dataset has given them up; nothing existing changes, and no settings to add or change. A site that goes back to v0.81.2 while a move is open starts normally: the tables are then in both datasets and nothing is lost. After the next update, Socio removes them from the old one only if nobody wrote to it in the meantime; otherwise it keeps both and says so in the log and the audit.

- Metrics and Erden projects are still in development: leave `metrics` and `erden-projects` off.

## v0.81.2 (2026-12-31)

Exporting a large dataset and changing one that's in use no longer hold up everyone else, and both say what is happening. Signing in through a provider brings you back to the page you opened, and dashboards explain in plain words why a block can't be shown.

- Exporting a large dataset no longer holds up everyone else on the server
- A change to a dataset that's in use says so and can be tried again
- Signing in through a provider brings you back to the page you opened
- A dashboard block that can't be shown says why in plain words

### Fixed

- **A change to a dataset that's in use says so.** When someone or something was reading the same dataset, a change could fail after two seconds with "database is locked", and the phone said that a value clashed with one of the table's rules. Now both say that the data is in use and to try again in a moment, and a changed cell on the web has **Try again**. Plugins, scripts and intake tokens get `503` with `Retry-After` and the code `dataspace.dataset_busy` instead of a `400`, so they know that nothing was saved and can send it again.

- **Exporting a large dataset as CSV or SQLite no longer holds up everyone else on the server** until the file is ready. The button says when the export waits for others, when the file is being prepared, and when it can't be made.

- **Giving a person's data to someone else says when that data is in use.** Nothing is moved then, and the admin is asked to try again in a moment. Before, they only saw a general error.

- **Signing in through a provider brings you back to the page you opened,** not to the home page.

- **A dashboard block that can't be shown says why in plain words,** and suggests a shorter date range where that helps. People who can edit the dashboard also see the technical reason.

- **Dashboards no longer say you lack access when data was deleted.** Where a figure can't be shown, they now say "This data is no longer available, or you don't have access to it." On the web with this release, on the phone with the next app.

- **One dataset that can't be read no longer takes a whole plugin page down.** Only the blocks over it say that they can't be shown.

- **Opening a table row on a dashboard shows up to 500 of its rows,** and says how many there are when there are more. On large analytical tables it used to load up to 10,000.

- **Sorting a large analytical table by a person works with thousands of people.** With 2,000 people and 3 million rows it takes about a third of the time, and tables twice that size no longer run out of time.

- **A number marked "Partial" says which days it covers,** such as "December 1 – 31, so far." On the web with this release, on the phone with the next app.

- **Rows you left open in a dashboard table don't open other rows** after someone changes what the table lists, for example by region instead of by month.

- **A dashboard's check needs dates when the block it marks follows the date range.** Saving a new or changed check without them is refused and says what to add. Dashboards you already have aren't affected.

### Upgrading

- Scripts, plugins and intake tokens that write to datasets should treat `503` with `Retry-After` (`dataspace.dataset_busy`) as "try again"; it used to be a `400`.

- Metrics 7 adds a table, `metric_lost_versions`, an empty column, `unseenTo`, on `metrics`, and a trigger that records a metric's old versions when its owner changes. It applies by itself at start, nothing existing changes, and v0.81.1 runs on it unchanged, so a rollback is safe. No settings to add or change.

- Metrics and Erden projects are still in development: leave `metrics` and `erden-projects` off.

## v0.81.1 (2026-12-30)

Switching accounts now starts every open tab afresh for the new account, and signing out of Socio also signs you out of the apps and plugins you opened from it. Dashboards name quarters by their months, show very large whole numbers, and work with tables named like "q0" on SQLite.

- Switch accounts in one tab and your other open tabs start afresh
- Signing out of Socio also signs you out of the apps and plugins you opened from it
- Charts and tables name a quarter by its months, and say the year on charts over more than one
- Dashboards show whole numbers above 9 quadrillion

### Fixed

- **Switch accounts in one tab and your other open tabs start afresh** for the new account. (#798)

- **Signing out of Socio also signs you out of the apps and plugins** you opened from it. (#800)

- **"Review and publish" starts afresh when you switch accounts,** and no longer brings you back to the dashboard after you've left the page. (#794)

- **Charts and tables name a quarter by its months,** such as "Apr – Jun 2026", and a chart that spans more than one year says the year on the first label of each. (#793)

- **Dashboards show whole numbers above 9 quadrillion.** Tiles stayed empty and charts left the point out. Where the exact digits aren't known, a short form such as "$90.1T" shows instead of rounded digits. (#787)

- **A table named like "q0", "q3" or "m0" can be used in dashboards and views.** On SQLite, the name could clash with a step of Socio's own query, and the figures failed to load. (#786)

### Upgrading

- Four migrations, each only adding: Apps 9 adds the table `app_session_links`; Erden 2 adds `erden_project_checks` and Erden 3 one empty column, `did`, to `erden_project_saves`; Metrics 6 adds `metric_kept_parts`. They apply by themselves at start, and v0.81.0 never reads or writes them, so v0.81.0 can run alongside during the upgrade and a rollback is safe. No settings to add or change.
- Metrics and Erden projects are still in development: leave `metrics` and `erden-projects` off.

## v0.81.0 (2026-12-30)

Dashboards and views that count by a date and time load several times faster. Publishing a dashboard now asks first and says who will see it, the date range offers this and last quarter, and a plugin's good backup is no longer turned down on a busy server.

- Dashboards and views that count by a date and time load several times faster
- Publishing a dashboard asks first, and says who will see it (analytics-1)
- "This quarter" and "Last quarter" in the dashboard's date range
- A plugin's good backup is no longer refused on a busy server (socio-174)

### New

- **"This quarter" and "Last quarter" in the dashboard's date range**: they're calendar quarters, with their days beside them.

### Changed

- **Publishing a dashboard asks first**: it says how many other people will see it, and how many of them can’t read all of its data. A dashboard with checks opens a page instead, **Review and publish**, which runs them and says which have to pass. If someone changed the dashboard meanwhile, nothing is published, and the page shows what changed. (analytics-1)

### Fixed

- **Dashboards and views that count by a date and time load several times faster.** With 50,000 rows, a total by day took about 5 seconds and now takes less than one, so fewer blocks say that they took too long.

- **A daily chart over a long date range no longer ends silently after 500 days.** Beyond 400 days, it says that there are too many days for the chart and asks for a shorter range.

- **Sharing, publishing and unsharing a dashboard count only the people who can really see it.** The dialogs said "everyone else in the Space", even when some of its people have no dashboards.

- **A table row opened on a dashboard left open past midnight shows the rows for the days on the page.** It used the new day's dates, so the rows could differ from the figure. If the page is more than seven days old, it first loads its figures again.

- **A check over data you can't read no longer says "Covers all dates".** It says only that you don't have access to its data.

- **Dashboards in a plugin's page: a table row now opens for the same dates as its table,** also when the page was left open past midnight. Plugins get this once they're rebuilt with the new `@socio/plugin-ui`.

- **A plugin's backup is no longer refused now and then for no reason.** On a busy server, Socio could stop reading a file of the backup before its first byte, and then turned the whole backup down as too short. (socio-174)

### Upgrading

- Dashboards 5 adds one empty column, `keptFrom`, to `dashboard_state`. It applies by itself at start, and v0.80.0 never reads or writes it, so v0.80.0 can run alongside during the upgrade and a rollback is safe. No settings to add or change.

- Metrics and Erden projects are still in development: leave `metrics` and `erden-projects` off.

## v0.80.0 (2026-12-29)

A dashboard can have one date range that every block follows, and its tables and charts now show names instead of stored values. Dashboards send each viewer only what they can read, and the early-access Home canvas can go full screen.

- One date range for a whole dashboard (analytics-19)
- Dashboards send each viewer only what they can read (analytics-28, analytics-29)
- Tables and charts show names, labels and yes or no instead of stored values (analytics-22)
- You can see which option is chosen on a dashboard's switches (analytics-18)
- Home (early access): a full-screen canvas, cards that make room, and the old Home cards (socio-196)

### New

- **One date range for the whole dashboard**: on a dashboard that has a range, a control at the top offers common ranges and your own dates, and every block that follows it changes with it. Blocks and checks with other dates say so. The choice is in the link. Dashboards without a range stay as they are. Ask a socio: "Give this dashboard a date range." It says what would change before it saves. (analytics-19)

### Changed

- Home (early access): the canvas fills the whole view and can go full screen. (socio-196)

- Home (early access): moving or resizing a card pushes the others out of the way instead of overlapping them. (socio-196)

- Home (early access): when you ask your socio from Home, you can see its thinking and tool calls. (socio-196)

- Home (early access): the old Home cards can be added again: your socios, Apps, At a glance and recent chats. (socio-196)

- Home (early access): "Pick up where you left off" lists only pages you created, saved or opened from search, not ones opened from the sidebar. Earlier page history is dropped, so that part starts empty. (socio-196)

- Home (early access): Keep and Undo stay in view in the socio's answer box over the canvas in short windows. (socio-196)

### Fixed

- **Dashboards send each viewer only what they can read.** Where someone can't read a block's data, they see its title and "You don't have access to this data". (analytics-28, analytics-29)

- **Text in dashboard tables starts on the left,** and only figures are aligned on the right. The total row no longer shows a dash where nothing is missing. (analytics-25)

- **When you share a dashboard, the number of people who can't read all its data covers only data you can read yourself.** Otherwise Socio says that it can't tell. (#686)

- **Dashboard tables and charts show names instead of stored values:** a choice's label, a person's name, and yes or no in words, and "No value" where a row has none. In Socio Mobile from its next build. (analytics-22)

- **An opened row lists only its own months.** Opening November could also list October as an empty row. No figure was wrong. (analytics-21)

- **When you lose access to a dashboard while it's open, its figures now leave the page,** whichever part finds out first. (#671)

- **You can see which option is chosen** on a dashboard's switches, such as "Cash | Accrual". Since v0.63.0, all options looked almost the same, above all in light mode. (analytics-18)

- **Screen readers no longer say "star"** before the note under a chart with partial periods. The star stays visible. (analytics-11, #653)

### Upgrading

- Pages 17 adds one empty table, `page_touches`, for the early-access Home's recent pages. It applies by itself at start, and v0.79.2 never reads it, so v0.79.2 can run alongside during the upgrade. No settings to add or change. (socio-196)

- Metrics and Erden projects are still in development: leave `metrics` and `erden-projects` off.

## v0.79.2 (2026-12-29)

Large dashboards on analytical tables no longer lose blocks: their queries wait in a fair line, and a figure that can't be refreshed just now stays, with its time. Text conditions and one-month views on those tables are faster, and chat steps say when files are missing or a result isn't known.

- Large dashboards no longer lose blocks; queries wait in a fair line (analytics-3)
- A figure that can't be refreshed just now stays, with its time (analytics-3, analytics-10)
- Faster text conditions and one-month views on analytical tables (analytics-3)
- Charts mark every bar the date range cuts short (analytics-8)
- Uploads and external tools say when files are missing or a result isn't known (analytics-2)

### Changed

- **Faster dashboards and views on analytical tables:** conditions on text, text searches and sorting by text no longer slow a query down. In a test with 6 million made-up rows, a query with one text condition took 0.2 s instead of 1.9 s. Texts with accents or in other alphabets gain less, or take as long as before. (analytics-3)

- **A dashboard or view for one month reads only that month** of an analytical table, not all of it. This helps when the table stores its dates as dates or times; lists of rows and running totals over all history take as long as before. (analytics-3)

- **Large dashboards on analytical tables no longer lose blocks.** Their queries wait in a fair line instead of being refused: people take turns, and a view someone opens goes ahead of their own dashboards. In a test with 6 million made-up rows and ten people opening twelve blocks each at once, 70 of 120 blocks were missing before; now all are drawn, in about 9 s instead of 19. One person's dashboard with 24 blocks takes 2 s instead of 9. (analytics-3)

- **A dashboard has 30 seconds for all its figures**, or as long as _Longest analytical query_ allows if that is longer. What isn't read by then says so; asked again, it is often ready. (analytics-3)

- **A figure that can't be refreshed just now stays.** The top of the page says how many blocks are older, from when and why, with _Try again_: "Updated 12:38 PM, 2 blocks from 12:37 PM." Each such block gives its own time. It works on the web and in Socio Mobile's next build. Such a figure goes as soon as a refresh finds that someone lost access to the data. (analytics-3, analytics-10)

- Leaving a dashboard, or changing a setting, stops the queries nobody waits for any more. (analytics-3)

- **A link can open one table of a dataset:** add `?table=<name>` to the dataset's address. Without it, or when that table is gone, the dataset opens as before.

### Fixed

- **Uploads where files are missing say so.** The step shows "3 of 5 files", and fails when none was stored. The socio is given the names of the missing files, to say them. (analytics-2)

- **A finished answer's folded line** says when files are missing, beside failed steps: "Worked for 5.4s · 2 steps · 1 failed · 2 files missing". (analytics-1)

- **External tools:** a call the tool answered with an error, or that wasn't sent, shows as failed. When nobody knows whether it worked, the approval says "Result unknown" and to check there before trying again. The socio is told not to repeat it by itself. (analytics-2)

- An approved action cut off by a restart is no longer reported to the socio as done. It hears the real result where there is a record, otherwise that it isn't known. (analytics-2)

- An upload that waits for approval shows its approval card in the chat. (analytics-2)

- **Charts mark every bar that the date range cuts short,** at both ends, and count only the days in the range: "Partial: Sep 28 (5 of 7 days) and Dec 28 (1 of 7 days)". Before, a first week with two days missing looked like a drop. Beside an earlier period with a different number of days, the note says so: "Last year: all 31 days." Tables mark such rows too, and socios are told the days. (analytics-8)

- Home (early access): blocks behave normally until you press Edit, which is also where you add blocks and ask your socio to arrange Home. (socio-196)

- Home (early access): asking your socio to change Home keeps the conversation, the same one as the Ask panel, so follow-ups understand what you said before. (socio-196)

- Home (early access): after a canvas change, your socio now reads the blocks in the order shown, so it can confirm what moved. (socio-196)

- Scrollbars everywhere match the sidebar. (socio-196)

### Upgrading

- Metrics 4 adds one empty table and index, `metric_samples`, which v0.79.1 never reads. (analytics-1)

- Metrics 5 adds one small empty table, `metric_lost_access`, which v0.79.1 never reads either. (analytics-1)

- Approvals 8: a nullable column (`outcomeUnknown`). v0.79.1 runs on the same schema and shows such a request as approved, with its sentence. Approvals settled before the upgrade stay as they were. (analytics-2)

- _Longest analytical query_: keep it at 50 seconds or less. Proxies, iPhones and Safari may give up on a page's request after 60. (analytics-3)

- Metrics and Erden projects are still in development: leave `metrics` and `erden-projects` off. (analytics-1)

## v0.79.1 (2026-12-29)

Steps a socio couldn't complete now show in the chat as failed with the reason, and checking a dashboard too often says so instead of failing. Asking your socio to move a block on the early-access Home canvas now puts it where you asked.

- Chat steps that didn't do anything show as failed, with the reason (analytics-1)
- Checking a dashboard too often says so instead of "Request failed (500)" (analytics-1)
- Home (early access): moving a block by asking your socio puts it where you asked (socio-196)

### Changed

- **Steps in a chat that didn't do anything show as failed**, with the reason: an item the board refused, or didn't file because a similar one exists, an approval the automatic review denied, a notification that reached nobody, and a handoff refused in a room. The phone app needs a build with this change. (analytics-1)

- **For agents:** when a job that runs until done has run, `job_status` answers `{ longRun: { … } }`, as `job_run` does, not those fields at the top level. Looking up a job that failed no longer shows the lookup as failed. (analytics-1)

### Fixed

- Checking a dashboard too often says so (`429`, "Too many dashboard checks: at most 30 a minute"), not "Request failed (500)". The text and the last problems found stay on the screen. (analytics-1)

- Home (early access): asking your socio to move a block on the canvas now puts it where you asked. (socio-196)

- Inference: saved provider reasoning is carried only within the person's own turns.

### Upgrading

- Metrics and Erden projects are still in development: leave `metrics` and `erden-projects` off. This release adds to metrics only behind that flag. No migrations and no settings to add or change. (analytics-1)

## v0.79.0 (2026-12-29)

Dashboards can stop a publish when a check fails, go back to draft or out of their Space, and be edited with JSON highlighted. A new Home page is ready as early access, off until an admin turns it on, and chat messages now send from a plain-HTTP address.

- Dashboard checks that can block publishing, and checks of whether the data is up to date (socio-118, analytics-1)
- Return a dashboard to draft, take it out of its Space, or share an existing one to a Space (socio-118, analytics-1)
- Dashboard definitions edited with JSON highlighted (socio-210)
- A new Home page as early access, off by default (socio-196)
- Chat messages send from a plain-HTTP address (socio-196)

### New

- **Home (early access):** Home shows what waits on you, where you left off and what is coming up, with a box to ask your socio. Drag and stretch blocks, add more from a live gallery, switch to a free canvas, or tell your socio how you want it; it proposes and you keep. It is off by default: an admin turns it on in Settings, Early access (for everyone, roles or people). A person's layout is saved in their preferences only once they change it. Web app only. (socio-196)

- **Checks that block publishing:** a dashboard check can be set to block publishing when it fails (`onFail`). (socio-118)

- **New checks:** whether the data is up to date (`fresh`), and the share of the data that has a problem (`share`). (analytics-1)

- **Return to draft and Unshare:** a published dashboard can go back to draft or be taken out of its Space. (socio-118)

- **Share to a Space:** an existing dashboard can be shared to a Space. (analytics-1)

- **Editing definitions:** the dashboard editor highlights JSON. About 1.4 MB (gzipped) of files load the first time someone opens the editor, not before. Dashboard definitions have a JSON Schema the server serves. (socio-210)

### Changed

- **Publishing:** publishing publishes the version the person saw, and first says how many other people in the Space will see it and how many of them can't read all of its data. A publish with an invalid JSON body or a malformed `baseVersion` answers 400, and one based on an older version answers 409. (analytics-1)

- **Saving:** saving a dashboard without changing anything no longer makes a new version. A definition's `$schema` line is accepted but never stored. (analytics-1)

- **For scripts:** saving (`PUT`) a dashboard whose checks have `onFail`, `share` or `fresh` needs `?form=edit`. (analytics-1)

- **Approvals** lists every pending request. (socio-196)

- **Plugin services update start-first:** for a plugin without persistent volumes, the new copy starts before the old one stops; plugins with volumes still stop first. An update is logged once it is healthy. (socio-194)

- The help page describes dashboard actions on the phone that arrive with Socio app 0.2.23. (analytics-1)

### Fixed

- Chat messages send from a plain-HTTP address. (socio-196)

- Rooms: tool results are matched to the turn that produced them.

- A dashboard or view step a socio was refused shows in the chat as failed. (analytics-1)

- A failed request names its error, and a read while the database is locked answers 503. (socio-194)

- A dashboard's breadcrumbs end with its title. (socio-212)

### Upgrading

- Six migrations, all additive, run once at the first start: pages 16 (a nullable `page_revisions.savedAt`, socio-196); metrics 1 to 3 (tables, columns and triggers), dashboards 4 (one table, `dashboard_metrics`) and erden 1 (three tables). No settings to add or change. (analytics-1)

- Feature flags: `home-now` is off by default; turn it on per site in Settings, Early access, or with `FEATURE_FLAGS=home-now=on` as the server default. `metrics` and `erden-projects` are in development: leave them off. With them off, their routes answer 404. (socio-196)

- To roll back to 0.78.0, no backup has to be restored: it runs on the same schema and nothing is lost. While on it, Home is the old page and saved layouts are kept; dashboards whose checks have `onFail`, `share` or `fresh` open but can't be saved or published, and can say "All checks pass" while one of those checks fails. Removing such a check to save there is permanent. Roll back the apps runtime and its socket proxy together. (analytics-1, socio-194)

## v0.78.0 (2026-12-25)

Plugins that ask for the new notify permission can send notifications to the people who use them, and a push subscription can belong to a plugin's own app, so the Factory app gets Factory's notices on its own. This release adds one notifications migration (expand only).

- Plugins can notify the people who use them, with an admin-acknowledged notify permission (socio-78)
- Push subscriptions scoped to a plugin's own app, such as the Factory app (socio-78)

### New

- **Notices from plugins:** a service plugin whose manifest asks for the new `notify` permission (the admin sees it on install and on the update that adds it) can send one person who may use it a notification about its own work, through Socio's own notifications: a toast while they use Socio, else their push devices. Only people the plugin was given an id for are found, the text is one-line labels without email addresses, the page it opens is the plugin's own, a notice with the same tag replaces the one before in browsers (the Socio phone app still shows each), and each plugin is limited to 60 a minute, 10 to one person (`POST /api/plugins/<id>/notify`, docs/PLUGINS.md "Notices"). (socio-78)

- **Push for a plugin's own app:** a push subscription can say which app made it (`app`, such as `factory` for the Factory app). It then gets only that plugin's notices, and while a person has one, that plugin's notices go only there, never to their Socio app, browsers or a toast in Socio; everything else still goes to Socio's own subscriptions only. (socio-78)

### Upgrading

- Notifications migration 5 (expand only) adds a nullable `app` column to `notification_push_subscriptions`. The release before runs on the same schema and keeps sending every notice to every subscription; no setting to apply. (socio-78)

## v0.77.0 (2026-12-24)

Plugins can now give a page to the workspace that shows one of their own dataset views, admins can add and remove plugin catalogs on the Extensions page, an update a plugin installed through Install updates automatically is rolled back when its service doesn't come up, and operators can rotate plugin identities from the server's shell.

- Plugin pages that show the plugin's own dataset view (factory-292)
- A Catalogs tab on the Extensions page for adding and removing plugin catalogs (socio-7)
- Automatic rollback when an update installed through Install updates automatically fails to start (socio-173)
- `plugins-cli.js rotate-identity` for plugin identities from the shell (socio-185)

### New

- **Plugin catalogs on Settings:** The Extensions page has a Catalogs tab where an admin adds a catalog by its address, with an optional access token that is saved as a Socio Secret in the same step, and removes one again. Catalogs the site sets in its environment are listed too, marked "Can't be removed here". (socio-7)

- **Automatic rollback of an automatic update:** when a plugin set to **Install updates automatically** gets an update and the new version's service doesn't start, Socio puts the previous version back, doesn't try that update again on its own, and tells the workspace's admins. A second automatic rollback of the same plugin within 7 days turns Install updates automatically off until an admin turns it on again. Admins can also roll back an update by hand. An update the site file approves is not rolled back automatically: admins are told, and an admin rolls it back. This needs the apps runtime from this release: with an older runtime nothing is rolled back automatically and admins are told instead. The plugins module gains two tables (migration 9). (socio-173)

- **Plugin identities from the shell:** `plugins-cli.js rotate-identity` rotates a service plugin's identity, or every installed, enabled one with `--all`, as a named workspace admin, the same way as Rotate identity on the plugin's page, audited as theirs with cli. Run it right after rotating the apps runtime's token, so each plugin's keys follow the new one. A plugin that fails is reported and the rest still rotate; `--dry-run` lists what it would rotate without writing. It prints identity versions only, never a token or key. Rotate identity on the plugin's page is now in the workspace audit too (socio-185, docs/SETUP.md "Plugin identities from the shell").

- **Plugin pages that show a dataset view:** a plugin's manifest can now give one of its pages to the workspace. At that page, Socio shows the plugin's own dataset view (a board, a table, a list), with its filters, sorting and view switcher, as the person, in place of the plugin's own page. If someone deletes the view, the page opens the table's default view and says so. Someone who can't read the dataset is told it isn't shared with them yet, and an admin gets a button to share it with a Space. A page can also say what it shows while the view is still empty. Plugins that use this need this release (`minSocio`) (factory-292).

## v0.76.2 (2026-12-24)

The Operator page now tells an operator when a model backend's saved context window is smaller than the one the site sets, and plugins' job reports can no longer hold up the job they report on.

- A warning when a backend's saved context window is smaller than the site's (socio-182)
- Plugin job reports give up after 5 seconds instead of holding up the job (socio-157)

### Changed

- **Context window warning on the Operator page:** when a model backend's saved context window is smaller than `MODEL_CONTEXT_WINDOW` for the same base URL and model, the backend's row on Settings → Operator says so, which value is used, and how to clear the saved one. It only warns: nothing stored changes, and the value used stays the same (socio-182).

### Fixed

- A plugin's job health report (`socio.jobs.report` in `@socio/app-sdk`) now gives up after 5 seconds, covering both the request and reading the answer, and never throws, so a slow or stuck Socio can't hold up the job it reports on. A late or cut-off answer no longer makes Socio treat the job as quiet for an hour. A job counts as stopped after twice its interval, at least ten minutes, as the SDK's docs now say (socio-157).

## v0.76.1 (2026-12-24)

Socio's server log no longer keeps row contents when a socio fixes a tool call a model got slightly wrong, and a plugin whose jobs are failing or have gone quiet now says so on its page.

- Repaired tool calls log only their shape, never row contents (socio-178)
- Failing and Stale badges for plugin jobs, and a Jobs section on the plugin's page (socio-157)

### Changed

- **Plugin job health on the page:** the Installed list and a plugin's page show a Failing or Stale badge when one of its jobs is failing or has stopped reporting (the same rules as the admin notice), and the plugin's page has a Jobs section with each job's state, last success and error code. A failing job that also goes quiet keeps its Failing badge (socio-157).

### Fixed

- When Socio fixes a tool call whose values a model sent as text, its server log now shows only the shape of what it read: numbers and true/false show as their type, and only the field names the tool itself defines are kept, so row contents such as phone numbers or email addresses used as keys no longer reach the log (socio-178).

## v0.76.0 (2026-12-24)

An admin can now let a plugin install its own updates: with **Install updates automatically** on, Socio installs a newer version of that plugin as soon as its catalog offers one, as long as the update asks for nothing new.

- Plugins can install their own updates, when an admin turns it on (socio-62)

### New

- **Install updates automatically:** a service plugin's page has a new setting, off by default, that any admin can turn on. While it is on, Socio installs a newer version from the plugin's catalog by itself, through the same review as **Update**, but only when the image is digest-pinned and the update adds no access, removes no stored settings and doesn't add `bridge.openAnyHttps`. Anything else waits for an admin's Update, with one notice saying why. Every change to the setting and every update it installs is in the audit log, and every admin is told. Uninstalling a plugin turns it off. An update this setting installs can't be rolled back in the app yet; that comes next. A site-file approval (`approvedUpdates`) for the same version is checked first (socio-62).

### Upgrading

- **Install updates automatically (socio-62):** plugins migration 7 adds the `plugin_update_policies` table; older builds never read it. Socio applies migrations 7 and 8 in either order, so a site that skipped v0.75.0 gets both. Nothing changes until an admin turns the setting on for a plugin.

## v0.75.0 (2026-12-24)

Plugins can now tell Socio when their scheduled jobs keep failing, and admins hear about it. A site can list more than one plugin catalog, and its site file can approve plugin updates so they install on their own. Issue comments take @mentions, and an operator can set up an intake token from the server's shell.

- Plugins report failing jobs, with a notice for admins and a metrics page (socio-157)
- Several plugin catalogs per site (socio-7)
- Plugin updates the site file approves install on their own (socio-146)
- @mentions in issue comments
- Chat step labels in your language (socio-149)

### New

- **Intake tokens from the shell:** `intake-cli.js setup-intake` makes a company dataset, a table in it and an intake token on that table from a JSON spec, as a named workspace admin, audited as theirs with cli. The token's value is the only thing it prints on stdout, so it can go straight into a secret store. Running it again with the same spec makes no second dataset or table, and a token of the same name is replaced only with `--rotate`; `--dry-run` shows the plan without writing (socio-172, docs/SETUP.md "Intake tokens from the shell").

- **@mentions in issue comments:** typing `@` in an issue comment lists the workspace's members; each person mentioned is told once per comment through their own notification channels, and a saved mention shows as a chip with their current name. Only active members can be mentioned, up to 20 per comment (CB-542, socio-6).

- **Several plugin catalogs:** `PLUGIN_CATALOGS` now also takes `https://` catalog URLs, with an optional bearer token named by `|ENV_NAME`, and admins can add catalog URLs of their own, from the sources the operator allows with the new `PLUGIN_CATALOG_SOURCES` (`/api/plugins/catalogs`). The Plugins page has a **Catalogs** tab for admins: each catalog in order with its state (OK, last good copy, failed or not offered, and why), its entries, last fetch and skipped or duplicate entries, Refresh, and adding (with an optional token saved as a Socio Secret), removing and reordering admins' own catalogs; when the operator doesn't allow adding, it says so in one line. With more than one catalog, Discover labels each extension with its source. The first catalog listed wins when two offer the same plugin, and the other copy is shown as a problem instead of silently replacing it. A URL catalog that can't be fetched keeps offering its last good copy, and never stops the server or the other catalogs (socio-7).

- **Plugins report failing jobs:** a service plugin tells Socio how each run of its scheduled jobs went with `socio.jobs.report` (`@socio/app-sdk`). A job that fails three times in a row, or keeps failing for an hour, or that stops reporting for twice its interval (at least ten minutes), gets the site's admins a notice (`plugin_job`) at Socio's next check, which runs every five minutes: when it starts, at most once a day while it lasts, and when every job works again. The notice names the job and its error code; the reason shows only on the plugin's page. The new `/metrics` endpoint shows the same to Prometheus, off unless `METRICS_TOKEN` is set (socio-157, docs/PLUGINS.md "Job health").

- **Plugins choose which pages the workspace may frame:** a plugin's manifest can list the paths on its own origin that the workspace may frame, with the optional `bridge.frame` (for example `["/app/", "/help"]`); its other pages refuse to be framed. Plugins without it get exactly the same headers as before (CB-543, socio-5).

- **Updates the site file approves:** a `file:` plugin catalog can list `approvedUpdates` next to `plugins`, each naming a plugin's id, version, digest-pinned image and who approved it. Socio then installs that update by itself within a minute, through the same review and acknowledgment as **Update**, and records it in the audit log with the approval; admins get a notice. It holds the update for an admin instead when anything differs from the approval: another digest, a version that isn't newer, an addition the approval doesn't list, deleted settings, or, for a plugin from outside Socio's own registries, any addition at all. Each hold is one audit line and one notice. URL catalogs can't approve updates. See docs/PLUGINS.md, "Updates the site file approves" (socio-146).

### Changed

- **Chat steps in your language:** the labels on a socio's steps in chat, such as reading a page or running a query, can now be translated, on the web and in the Socio app (socio-149).
- **A plugin's status shows when it isn't fully up:** on the Extensions page and a plugin's own page, the status turns solid green only once every copy of a service runs ("3 of 3 running"). "Starting" and a partial count such as "2 of 3 running" now show in a plain outline, so they no longer look done (socio-170).
- **Feature names in your language:** the names and descriptions of early-access features on the settings page can now be translated (socio-138).
- **Socios fix small tool input slips themselves:** a list or object a model sends as JSON text (`"params": "[1, 2]"`) is now read for every socio, as numbers and true or false sent as text already were, without the `tool-call-recovery` flag. The tool's answer tells the model which fields were read and how (`coerced: ["params: JSON text read as an array"]`), so it sends them right next time, and the server log shows the shape each field was read as, with its text replaced by its length. Anything unclear, such as broken JSON, a word where a number belongs or a missing field, is still refused (socio-134, docs/SETUP.md "Tracing").

### Fixed

- A socio on a small model asked to fill a table with hundreds of rows now writes them in batches its replies can hold, and when a reply runs out of room before it does anything, the socio tries once more in smaller steps instead of stopping with "replies kept hitting its length limit" (socio-133).
- After an upgrade, a view of a dataset with a table of more than a million rows now shows how far its one-time preparation is, instead of 0% until it is done (socio-132).
- A plugin's status on its settings page and on the Installed list now moves from "Starting" to "2 of 3 running" (or to "Not responding" when Socio gets no answer about it) on its own as the service comes up, without reloading the page (socio-3).

### Upgrading

- Issues migration 19 adds two tables for comment mentions and their notices; older builds never read them.
- **Plugin job health (socio-157):** plugins migration 8 adds the `plugin_jobs` and `plugin_job_notices` tables; older builds never read them. To let Prometheus read `/metrics`, set `METRICS_TOKEN` (24+ characters, or `METRICS_TOKEN_FILE` as a swarm secret) and scrape `http://<app service>:4310/metrics` with `Authorization: Bearer <token>` over a network the app shares with Prometheus. Unset, `/metrics` answers 404 and nothing changes.
- **A plugin that declares `bridge.frame`:** on Socio 0.69.0 or later but older than this release, its catalog entry is skipped (as "needs Socio X or later" when `minSocio` is set), and an installed copy keeps its current manifest until the site upgrades; the rest of the catalog is unaffected. Before 0.69.0 the unknown field refuses the whole catalog and the instance doesn't boot, so never give such a catalog to an instance before 0.69.0. Set `minSocio` to this release in a manifest that uses it.
- **Plugin catalogs (socio-7):** nothing to change; existing `PLUGIN_CATALOGS` values work as before. One change in behavior: when two catalog files list the same plugin, the first file listed now wins (it was the last). To let admins add catalogs, set `PLUGIN_CATALOG_SOURCES` to the origins or host suffixes they may add from; unset, they can't add any. URL catalogs' last good copies are kept in `plugin-catalogs/` next to the database. Plugins migration 6 adds the `plugin_catalogs` table for admins' catalogs; older builds never read it.
- **Approved plugin updates (socio-146):** nothing changes until a catalog file carries `approvedUpdates`. Older releases ignore the key, so a site file with approvals still boots on them and their updates wait for an admin's tap.

## v0.74.0 (2026-12-23)

Socios on small models now get a short version of the data and dashboards reference, so it fits their context window and leaves room for the work.

- A short data reference for socios on small models (socio-135)

### New

- **A short data reference for socios on small models:** a socio whose model has a context window of 64k tokens or less now reads Data and dashboards for agents in short (`/docs/data-for-agents-short`, under 6,000 characters: worked examples first for looking at data, making and changing a dashboard and making a view, then the rules and the codes), and reads any detail of the long article in one call by section name (`read_docs /docs/data-for-agents/query-spec`, `…/codes`, `…/examples/monthly-chart`). `agent-docs-compact` now gives the short reference on any window, for a small model that declares a big one (socio-135, docs/SETUP.md "Feature flags")

## v0.73.0 (2026-12-23)

Ask a socio now sits beside the page you are working on, and keyboard users get a Skip to content link and their place back after Search. Admins can also set a plugin's own secrets from the server's shell.

- Ask a socio docks beside the page, with one compact header (CB-584)
- Skip to content jumps past the workspace navigation (CB-483)
- Closing Search Socio puts keyboard focus back where it was (CB-484)
- Set a plugin's own secrets from the server's shell (socio-148)

### New

- **Plugin secrets from the shell:** `secrets-cli.js set-plugin-secret` sets a service plugin's own secret from stdin, as a named workspace admin, audited as theirs with cli; `list-plugin-secrets` shows what is set (socio-148, docs/SETUP.md "Plugin secrets from the shell").
- **Skip to content:** the first Tab on any workspace page offers a link that jumps past the navigation to the page's content (CB-483).

### Changed

- **Ask a socio docks beside the page:** the panel opens next to the page instead of over it, with one compact header and one content column, so you can read the page while you ask (CB-584, CB-591, CB-595).
- **Getting-started guide offer:** it sits after Help as a labeled section rather than a popup, so it no longer takes the first Tab; Escape or clicking away dismisses it for good, like Not now (socio-151).

### Fixed

- The dashboards list now shows a dashboard a socio makes or changes in the Ask panel right away.
- New chat stays visible on Home while it offers the getting-started guide (CB-482).
- Closing Search Socio returns keyboard focus to where it was, on desktop and in the phone-sized sheet (CB-484).

## v0.72.1 (2026-12-23)

New dashboard now opens a socio's chat, and the short dashboard reference tells socios what a chart's labels are.

- New dashboard opens the Ask a socio panel, from the dashboards list, its empty state and a dataset's page (CB-452)
- Socios on small models get a chart's labels right on the first try (CB-452)

### Changed

- **New dashboard opens the Ask a socio panel:** New dashboard on the dashboards list, its empty state and a dataset's page open the Ask a socio panel beside the page with the request filled in and not sent (from a dataset's page, the conversation is about that dataset), instead of a screen of its own. A socio that can't read one of your datasets (or, for an admin, a plugin's) asks for access in the chat, so the screen's Give read access button is gone; for someone else's dataset its owner gives the socio access. A dashboard a socio makes or changes shows in the chat as a card with its title, whether it is a draft, and Open, and the data and dashboard tools read as plain steps ("Made a dashboard “Sales”"). `/dashboards/new` opens the list with the panel; `/dashboards/new?advanced` is still the JSON editor, linked as Advanced next to New dashboard (CB-452)

### Fixed

- **Short dashboard reference for agents:** it now says a bar or line chart has no `yLabel` (the series' labels name the values), which a socio guessed by analogy with `xLabel`, costing a refused check.

## v0.72.0 (2026-12-23)

This release helps socios on small models build dashboards, makes the dashboards list easier to browse, and brings back the app lock switch now that the Socio app enforces it.

- The dashboards list shows each dashboard as a card with a sketch of its layout, with search, filters and your recent ones on top (CB-404)
- Socios use the model's whole context window when the server names it, so they read docs and data in fewer steps (socio-136)
- Socios on small models get a short dashboard reference and recover tool calls the model gets almost right, as early access (CB-452)
- Socios read plugins' analytical tables through query specs (CB-652)
- Admins can require the app lock for the Socio app again (CB-379)

### New

- **A short dashboard reference for agents:** the help article Dashboards for agents (`/docs/dashboards-for-agents`) starts with a complete dashboard (a monthly bar chart, a tile against last month, a top list), then the definition, the block types, the query spec and the common errors, short enough for a small model to read in one go

### Changed

- Settings → General → The Socio app on phones shows the **Require the app lock** switch again, now that the Socio app enforces the lock (app 0.2.16). A workspace that turned it on while it was hidden keeps that value (CB-379)
- **Socios on small models build dashboards from the short reference (early access, `agent-docs-compact`):** with the flag on, the data tools send socios and connected agents to the short reference instead of the long one, and help articles reach them without the padding of their tables, so a socio no longer pages through the long article in small pieces
- **Tool call recovery (early access):** a new `tool-call-recovery` flag, off, for small models on OpenAI-compatible servers. With it on for a person, their socios' Chat Completions tools show optional fields as optional, a tool input sent as JSON text where an array or object belongs is read, a failed input's error tells the model each field to fix and how, and a tool call the model wrote out as `<tool_call>` text runs as a real call instead of ending the turn
- **Dataset preparation is logged:** the one-time row-stamp preparation of an existing dataset now writes `Data space:` lines to the server log (start, progress at most once a minute, finish, or why it stopped), by dataset id only (CB-451)
- **Socios read analytical tables through query specs.** A socio now sees a plugin's analytical tables (its append-only history) in `describe_source` and reads their rows with `preview_query` and its dashboards, in the datasets granted to it that its person may read, under the same per-query limits as people; its SQL (`data_query`) points to `preview_query` for them, and the DuckDB SQL route stays closed to socios. On those tables a socio lists views and reads or writes their definitions, but no one reads rows through a view over an analytical table yet (CB-652)
- **Dashboards list:** dashboards show as cards with a small sketch of each one's layout, its description, the datasets it reads, where it is kept, its status and who made it, or as rows; search, filter by where and status, sort by recent or name, and see the ones you opened last on top. With no dashboards yet, the page says what one is and offers Ask a socio, New dashboard and the help article (CB-404)

### Fixed

- **Context window from MODEL_CONTEXT_WINDOW:** a self-hosted backend with no context window of its own, whose base URL and model are the server's `OPENAI_BASE_URL` and `OPENAI_MODEL`, now uses `MODEL_CONTEXT_WINDOW` instead of the 32,768-token default (it used to seed the first backend only, once). A window set on the Operator page still wins; the Platform page and the backend editor show which applies. A site that sets `MODEL_CONTEXT_WINDOW` gets the larger window on its next start, so long turns send longer prompts (socio-136)
- A tool call whose arguments a model's server sent before the call's name or id (often the first of parallel calls) is repaired again when its JSON is missing a closing brace, instead of failing with "Failed to parse tool arguments as JSON" (CB-12)
- A chart's axis no longer shows the same label on two ticks: neighbors that would read alike get more digits (CB-452)
- **Dataset views:** a view a connected agent or a socio made is marked as theirs on its tab and over its rows, and the view routes answer `createdVia` (the same type as a dashboard's `updatedVia`) for it; older clients ignore the new field (CB-451)

### Upgrading

- **One migration, add only:** `approval_requests` gets a nullable `words` column (approvals 7), so an approval notice is written in its reader's language
- **Self-hosted model settings:** a site that sets `MODEL_CONTEXT_WINDOW` and whose backend stores no window starts using it on this release (CBN: 32,768 to 262,144 tokens); expect longer prompts on long turns (socio-136)

## v0.71.0 (2026-12-23)

This release fixes data views and dashboards: charts at extreme values, the new dashboard's Ask a socio screen, which now says when the socio can't read your dataset, and help docs that socios can read. A computer that keeps failing to start now says why and tells the admins (CB-644), and more of Socio's screens and notices are in your language.

- Dashboard charts draw values near the largest a number can hold (CB-452)
- A new dashboard opens on asking a socio, and says when it can't read your dataset (CB-452)
- Socios can read the help docs and build dashboards and views from a request (CB-452)
- A computer that keeps failing to start is named, and the admins are told (CB-644)
- More of Socio's screens and notices in your language

### New

- **Group by the elements of an array.** A query can group a JSON field of arrays by element (`{ "field": "categories", "each": true }`), so a dashboard counts listings per category without copying totals into another dataset. A row counts once under each distinct element, rows with none are in the empty group, and totals still count each row once, on transactional and analytical tables alike. The elements are texts and whole numbers up to 9,007,199,254,740,991 (2^53 − 1); numbers are read as doubles, and decimals and larger numbers are not grouped (CB-403)

### Changed

- **Date and time fields on text columns.** A `datetime` field may now sit on a text column of ISO 8601 instants (`2026-01-31T09:30:00Z`, with an offset, or without one, which reads as UTC), as many datasets and plugin tables store them. Date windows, time buckets in the viewer's time zone, filters, sorts and formatting work on them in both table kinds; text that names no instant is left out of windows instead of failing the query (CB-646)
- **New dashboard:** opens on asking a socio to build a draft, with the JSON editor behind Advanced (CB-452)

### Fixed

- **Socios can read the help docs.** A socio now has the help articles (a new Help docs capability: `list_docs`, `search_docs`, `read_docs`, filtered by the role of the person it acts for), so it can build dashboards and views from a request and answer how-to questions. Its dashboard and view tools point to the format reference, and a refusal says what was expected at each path instead of "Invalid input" (CB-452)
- Huge dashboard tile values now show in short form instead of every digit (CB-452)
- **A computer that keeps failing to start tells the admins, and its panel says why (CB-644).** After 3 failed starts in a row of one socio’s computer, on a schedule or by hand, every admin gets one notice with the socio, the count, when the first failure happened and the cause. They aren’t told again until the computer starts. An admin changes the count in **Settings → General → Computers** (`COMPUTER_START_FAILURES_ALERT`). The Computer panel now explains a failed start or action in plain words instead of “Computer service returned HTTP 503”: a missing computer image says so and that an admin needs to fix it, and any other 503 says the computer service isn’t available right now. A job that starts a computer whose image is missing now fails at once instead of waiting out its start time.
- **New dashboard:** when the socio you ask can't read the dataset you picked, the screen says so and, for your own dataset, offers to give it read access (CB-452)
- **Charts:** bars and lines no longer vanish when values are near the largest a number can hold (CB-452); a stack too large to add up says so instead of drawing nothing
- **A missing computer image is named.** When the image computers start from is not on the server, the computer supervisor says so in one line at start-up and in its health check, and a computer start answers "The computer image … is not on this server" with the code `computer_image_missing` instead of a bare "could not reach Docker" (CB-644)
- A socio that sees only its scratch dataset is told how other datasets reach it (the person's grant or approval, an admin's grant for a plugin's dataset), and that sources are named by id. Connected agents' `preview_query` no longer lists a `limit` key (CB-645, CB-403)

### Upgrading

- **Plugin authors:** declare a `datetime` field on a `TEXT` column only in plugin versions meant for sites on this release or later: an older Socio refuses that manifest at install (CB-646)
- **Three migrations, add only:** `notification_in_app` (notifications 4) and `issue_watch_outbox` (issues 18) each get a nullable `words` column, so a notice is written in its reader's language, and a new `computer_start_failures` table (computers 3) counts a computer's failed starts (CB-644). An older build during a deploy (or after a rollback) ignores them. One new setting, `COMPUTER_START_FAILURES_ALERT` (Settings → General → Computers), sets how many failed starts in a row tell the admins.

## v0.70.0 (2026-12-22)

This release brings dataset views and dashboards to every site. Save filtered, sorted and grouped views of a dataset's rows, and build dashboards of tiles, charts, tables and checks over your datasets, for yourself or shared in a Space.

- Saved views of a dataset's rows, for yourself or for everyone who reads it (CB-451)
- Dashboards over your datasets, kept for yourself or shared in a Space (CB-452)
- Both are on by default, and an admin can turn either one off

### New

- **Dataset views:** save filtered, sorted and grouped views of a dataset's rows, for yourself or for everyone who reads it (CB-451)
- **Dashboards:** tiles, charts, tables and checks over your datasets, kept for yourself or shared in a Space (CB-452)

### Upgrading

- **Dataset views and dashboards are on by default.** On first use of an existing dataset, views prepare its rows in the background and show progress, and they need free disk space (about 64 MiB plus a margin). An admin can turn either feature off under Settings → Optional features (CB-451, CB-452).
- **Two migrations, expand only:** `data_views` gets a `createdVia` column and `data_view_drafts` a `via` column (the agent or socio a view or draft came through), and `dashboard_versions` gets a `savedEvent` column (a publish's history entry). An older build during a deploy (or after a rollback) ignores them. No new settings.

## v0.69.0 (2026-12-21)

This release lets plugins reach their allowed hosts again: since v0.68.3, every outbound request from a plugin was refused. A plugin can also now use its workspace's issues board as itself, and a catalog entry written for a newer Socio is skipped instead of stopping the app from starting.

- Plugins can reach their allowed hosts again on every site (CB-28)
- A plugin can read, file and triage issues on its workspace's board as itself
- A catalog entry this build can't read is skipped instead of stopping the app
- A plugin manifest can say which Socio it needs

### New

- **A plugin can use its workspace's issues board as itself.** A service plugin's manifest may declare `hostAccess: { "issues": "read" | "write" | "triage" }`. The plugin then lists, reads, files, comments on and (with `triage`) changes the status, priority, labels and assignee of the issues on the workspace it is installed on, with its own identity token and proof over the internal address, and no setting, service key or OAuth connection. Its calls act as the plugin's own actor, a workspace user named after it that is never one of the admins or a person, so the board shows the plugin as the author; uninstalling keeps it as the author of what it did. Only the routes its level lists pass, rate-limited per plugin, and every write is a workspace audit line. The install page and the plugin's page show the level, and an update that adds or raises it waits for the admin's acknowledgment. `GET /api/issues` also takes `sort`, `limit` and `offset`, and a page of it answers `total` and `next`. See docs/PLUGINS.md, "Using the host's issues board".
- **A plugin manifest can say which Socio it needs.** `minSocio: "0.69.0"` is read before any other field: a build below it skips the entry with "needs Socio 0.69.0 or later". A plugin that adds a manifest field should set it. Builds before this release don't know `minSocio` either, so give a catalog that sets it only to instances on this release or later. See docs/PLUGINS.md, "Manifests for newer Socio".

### Fixed

- **A catalog entry written for a newer Socio no longer stops the app from starting.** Every file catalog entry was checked strictly, so one field this build doesn't know (Factory 0.17.0's `hostAccess` on v0.68.5) refused the whole catalog, and the app exited at boot. Now that entry is skipped: the app starts, the catalog's other plugins are offered, and a plugin installed from that entry keeps running as it was installed. The **Plugins** page lists each skipped entry and why, and the log names it once at boot. A banned field still skips its entry; a catalog file that isn't JSON or has no `plugins` list still refuses to boot.
- **Plugins can reach their allowed hosts again on every site (CB-28).** Since v0.68.3, the apps runtime read each plugin's allow list from its service's environment, which the Docker socket proxy hides, so after every provision and every minute it told the egress proxy the plugin's list was empty, and the egress proxy refused the plugin's real credentials as superseded: every outbound request from a plugin was denied, and a change that dropped a host didn't close the old credentials first. The socket proxy now passes the runtime a plugin service's allow list, decoded from its `HTTPS_PROXY` (the hosts only, never the credentials), and the runtime announces that. A plugin's own env may no longer set `HTTP_PROXY`, `HTTPS_PROXY` or `NO_PROXY`: the runtime sets them.

### Upgrading

- **One migration, expand only:** `service_accounts` gets a `pluginId` column for the plugins' own actors. An older build during a deploy (or after a rollback) ignores it, and lists a plugin's actor among the service accounts, where an admin could make a key for it; this build hides it and refuses that.
- **Plugin egress comes back with the apps image alone.** The apps runtime and the socket proxy ship in the same image, so deploying this release fixes it: at the next network repair (within a minute) the runtime announces each running plugin's real list, and its existing credentials work again. Plugins don't need to be set up again.
- **Run this release before a catalog that uses its fields.** A build before 0.69.0 checks every catalog entry strictly and refuses to boot on a field it doesn't know, including `minSocio` and `hostAccess`, so update every site that reads a catalog to 0.69.0 before that catalog adds an entry with either one. From this release on, such an entry is skipped instead.
- **A plugin's env may no longer set the proxy variables.** A catalog entry whose service `env` sets `HTTP_PROXY`, `HTTPS_PROXY` or `NO_PROXY` is now refused at its next provision, since the runtime sets them; none of the bundled plugins do. No new settings.

## v0.68.5 (2026-12-21)

This release fixes plugins that stopped answering after v0.68.4 when the catalog offered a newer version than the one installed. A site can now allow both versions of a plugin at once, so the installed one keeps serving until an admin updates it.

- Plugins installed at an older version than the catalog's answer again after v0.68.4
- A site can allow more than one version of each plugin to run

### Fixed

- **An installed plugin keeps serving while the catalog offers a newer digest.** `APPS_RUNTIME_IMAGE_PINS` and `SOCKET_PROXY_IMAGE_PINS` held one digest per plugin, so a site that pinned the catalog's newer digest before an admin tapped **Update** could no longer provision the installed one. Nothing changed while the service's install revision still matched, but v0.68.4 changed every revision (the origins), so the plugins tick tried to set each service up again, the runtime refused the installed digest, and the plugin's public webhook paths answered `502` from then on, since the service never got the new revision. Both pin lists now take several digests per plugin: a repeated `<plugin id>=` entry adds one. A digest on neither list still never runs, and the refusal now names the digest that isn't pinned.

### Upgrading

- **Pin the installed digest beside the catalog's.** While the catalog is ahead of an install, list both in `APPS_RUNTIME_IMAGE_PINS` and `SOCKET_PROXY_IMAGE_PINS` (the same string), such as `factory=<name>@sha256:<installed>,factory=<name>@sha256:<catalog>`, and drop the installed one once the admin has updated. Deploy this release's app and apps images before (or with) a list that repeats an id: an older runtime or socket proxy keeps only the last entry of an id, so put the catalog's digest last, and it behaves as it did before. A plugin image named by repository only (the bundled planner) needs exactly one pin. No migrations, and no new settings.

## v0.68.4 (2026-12-21)

This release keeps plugins' data reads and writes working while the backup briefly locks the database, and lets a server that hangs end itself so it is replaced, instead of waiting minutes to be stopped. A plugin's settings can also default to the plugin's or the site's own address, so no admin has to type them.

- Plugins' data reads and writes no longer fail while the backup checkpoints the database
- A server that hangs ends itself after two minutes and is replaced
- Plugin settings can default to the plugin's or the site's own address

### Changed

- **Plugin `url` settings can default to an origin Socio knows.** A manifest's `url` setting may declare `"defaultFrom": "pluginOrigin"` (the plugin's own public app origin) or `"defaultFrom": "siteOrigin"` (the host site's, `APP_ORIGIN`). Its value is the saved one when it isn't empty, else its fixed `default`, else that origin. With nothing saved and no fixed `default`, `PLUGIN_CONFIG` carries the origin as if it had been saved, and so does a bundled plugin's `config()`; the settings form shows it as the field's default, and a required `defaultFrom` setting counts as set while its origin is known. A `{ "fromConfig" }` egress entry on such a setting resolves the same way and passes the same host rules (an `http` origin or a local name adds no host, and the plugin's page says why), and an update's review resolves both versions with the same origins. The catalog refuses `defaultFrom` on anything but a `url`, with another value, on a name longer than 64 characters or on more than 4 settings. Service plugins also get two new variables, `CB_PLUGIN_ORIGIN` (the plugin's public app origin) and `CB_SITE_ORIGIN` (`APP_ORIGIN`, absent when that is unset). Both origins come from Socio's configuration, never from a request's headers. See docs/PLUGINS.md.

### Fixed

- **The data API no longer fails while Litestream checkpoints.** Audit rows, usage stamps and data query runs were written as bare statements on the server's shared connection, which has no busy timeout, so when Litestream's checkpoint held the database's write lock for a moment, the `data_audit` insert failed with `SQLITE_BUSY` and a plugin's `query`, `read-batch` or `batch` answered `500` after its read or write had already succeeded. Those records now run in a transaction of their own, at once when the lock is free, else queued behind it without holding up the request. A batch write that answered `500` this way before had already written its rows, so a caller that retried it may have written them twice.
- **A read that meets a busy database is tried again, and charged once.** A data API read (`query`, `read-batch`, `read`, `analyticsQuery`, `files.read` and any `GET`) that meets another process's lock is tried again a few times within about half a second and counts as one operation against the caller's budget however many tries it took. If the lock is still held, it answers `503` with `Retry-After: 1` and `dataspace.database_busy`. Writes are never tried again and still fail with `500`, since part of a write may already have taken effect.
- **The API's error log says where a request failed.** `API request failed` now names the method, the route's pattern, the error names down its `cause` chain, the SQLite result code and the failed statement's verb and table, never a message, the SQL text or a value.
- **A hung server ends itself instead of waiting out the grace period.** When the app's main thread stopped running for good (stuck in native code), its shutdown drain could never start, and the task held on until the stack's SIGKILL 330 s after SIGTERM. A watchdog thread now ends the process once the main thread has not run for `HUNG_EXIT_SECONDS` (120 s by default in the image, `0` turns it off), after writing `hung-<time>.json` to the reports folder with what the kernel says the thread was doing (running, waiting on the disk or sleeping on a lock, its CPU time, memory and pressure). A slow drain keeps the loop turning and is never ended.
- **The healthcheck's stall capture.** A capture removed its own placeholder as it started, so the next failing check started a second one; the placeholder now stays until the result is written. A capture that can't pause the thread records the same native-side facts instead of only "No pause". The inspector such a capture leaves open is closed by the next passing check.

### Upgrading

- **The app image runs the server under tini (PID 1).** The analytics and updater images, built on it, do too. tini forwards every signal to the server and exits with its status; a stack that sets `init: true` keeps working (Docker's init, then tini, then the server; the healthcheck finds the server by its entry under either). A stack that overrides the image's `entrypoint` leaves the server as PID 1, where the kernel ignores the watchdog's SIGKILL: it then only writes the report and says so. New setting `HUNG_EXIT_SECONDS` (0, or 30 to 3600; a bad value stops the start).
- **Every service plugin is set up again once after the deploy.** Each one now gets `CB_PLUGIN_ORIGIN` (and `CB_SITE_ORIGIN` when `APP_ORIGIN` is set), and the origins are part of its install revision, so the plugins tick (or the next settings apply) provisions each enabled service plugin whose service carries a revision label once, restarting its tasks with a new identity version. Until its service is provisioned again, at most one reconcile pass, a plugin's public webhook paths answer `502`, as for any service not on its installed revision. A service set up by an older runtime without a revision label is not provisioned again on its own and keeps running without the two variables: rotate its identity (`POST /api/plugins/<id>/identity`), disable and enable it, or save a setting to set it up with them. A later change to `APP_ORIGIN` or `APPS_HOST` sets them up again the same way. Deploy the apps runtime from this release with the app: an older runtime sets neither variable.
- **Data API reads may answer `503` `dataspace.database_busy` where they answered `500`.** A plugin or script should send such a read again after its `Retry-After`. Audit rows written while the lock is held land shortly after it is released, not at once. No migrations, and no new settings beyond `HUNG_EXIT_SECONDS`.

## v0.68.3 (2026-12-20)

This release fixes off-site backups and restores of large databases, which timed out once a database grew past what an upload could send in 30 seconds. A plugin can also no longer open new connections to a host that was removed from its allowed list.

- Off-site backups and restores of large databases no longer time out
- A plugin can no longer open new connections to a host removed from its allowed list (CB-443)

### Changed

- **TypeScript 7.1.2 and React Router 8.5.5.** TypeScript moves from 7.1.0-beta to the stable 7.1.2, and the tsconfigs drop `esModuleInterop`, which TypeScript 7 always applies and deprecates. React Router (`react-router`, `@react-router/dev`, `@react-router/node`) moves from 8.5.3 to 8.5.5.

### Fixed

- **Object-storage requests get time for their body.** Each S3 request had a fixed 30 s limit covering its whole body, and a backup sends the sealed database as one PUT, so off-site backups of databases larger than the uplink could send in 30 s failed on every run with `Object storage PUT failed: timed out.`, and restores of such snapshots could not be read back. A request with a body now gets the base 30 s plus its send time at `minBytesPerSecond` (a new `S3StoreOptions` field, 1 MiB/s by default), and an answer with a `Content-Length` gets the base time plus its length at the same rate once its headers arrive. Requests without a body and answers without a length keep 30 s. A 5xx answer's body is read under the same deadline, so a stalled error body is cut off and retried, and deadlines longer than Node's largest timer delay run to their full time.
- **The egress proxy refuses a plugin's superseded credentials (CB-443).** A plugin's egress credentials never expired, so after a catalog update or a changed `fromConfig` setting dropped a host, a plugin that kept its old `HTTPS_PROXY` could still reach that host. The apps runtime now tells the egress proxy each plugin's current allow list after every provision and at every network repair, and the proxy refuses new connections with credentials for any other list (`403`, logged as `superseded credentials`). A tunnel already open stays open until the connection or the plugin's task closes; a provision that changes the list replaces the tasks. A provision that drops a host, and the removal of a plugin with egress, first close the plugin's egress at the proxy and fail with `503` when the proxy does not confirm. Credentials keep their format, so running plugins need no new provision; mini apps are checked as before.

### Upgrading

- **Deploy the apps runtime and the apps egress proxy from this release together (CB-443).** A proxy of this release beside an older runtime refuses plugins' egress until the new runtime's first repair; an older proxy beside this runtime checks nothing, and this runtime then refuses a provision that drops a host and the removal of a plugin with egress (`503`) until the proxy is updated. Run the apps egress proxy as one replica: each allow-list announcement reaches one task. After the proxy restarts, plugins' egress is refused for up to a minute, until the next repair tick. No migrations and no new settings.

## v0.68.2 (2026-12-17)

This release ships Node 26.15.1, which fixes a critical flaw in how Node reads JSON that could let crafted input take over the server (security); v0.68.1 had the fix but published no images, because its arm64 sandbox build failed on Grok. Grok now works in the coding sandbox on every arm64 server. Update right away.

- Node 26.15.1 everywhere, fixing a critical JSON flaw (CVE-2026-143945), now as published images
- Grok works in the coding sandbox on any arm64 server

### Fixed

- **Grok runs in the arm64 coding sandbox on any arm64 CPU.** Grok Build's source compiles its arm64 Linux binary for one server CPU (Neoverse V2), so on other arm64 machines `grok` stopped with "Illegal instruction", and the v0.68.1 release build failed on it. The socio-coding image now builds it for a generic arm64 CPU, with the source's other flags kept; amd64 is unchanged. The image's `grok --version` check now runs on every release build, even when the binary comes from the build cache, and Grok's dependencies are fetched in the same step as its build, so a build on a fresh machine no longer fails offline when only the fetch was cached.

### Upgrading

- **v0.68.1 published no images or GitHub Release: deploy v0.68.2 instead.** Its release build stopped at the arm64 sandbox image, so none of its images reached the registries. v0.68.2 carries everything in v0.68.1, so follow v0.68.1's upgrade note with this release's tag: deploy every image from it (the apps runtime, coding-git, coding egress, coding sandbox and browser images all carry Node 26.15.1), not only the app.

## v0.68.1 (2026-12-17)

Socio and every image it ships now run on Node 26.15.1, which fixes a critical flaw in how Node reads JSON that could let crafted input take over the server (security). Update right away.

- Node 26.15.1 everywhere, fixing a critical JSON flaw (CVE-2026-143945)

### Fixed

- **Node 26.15.1 fixes CVE-2026-143945 (critical).** Node 26 before 26.15.1 could corrupt memory in `JSON.parse` on malformed, deeply nested input, which could crash the server or, under some conditions, let an attacker run code on it. Every Node image built from this repository (the app and its browser, analytics and updater variants, apps runtime, coding-git, coding egress and the coding sandbox) and CI's image now use `node:26.15.1-bookworm-slim`, pinned by digest, as do `.nvmrc`, `.node-version` and package.json's `engines`. The move also brings in Node's 26.13.1 and 26.15.0 security releases, which Socio's 26.13.0 had missed.

### Upgrading

- **Deploy every image from this release, not only the app.** The apps runtime, coding-git, coding egress, coding sandbox and browser images all carry the new Node, so each must be rebuilt from the tag and redeployed to get the fix; the computers supervisor runs on Bun and is unchanged. A source install needs Node 26.15.1 or later within 26: `engines` now refuses older versions.

## v0.68.0 (2026-12-16)

A person can now keep several ChatGPT connections and use each one as a Codex account for coding sessions, next to their Claude accounts in one list. Extension pages can also send a person straight to the right workspace settings page. Codex accounts show only where an operator allows ChatGPT plans for coding.

- Several named ChatGPT connections, each usable as a Codex account for coding
- Claude and Codex accounts in one list, with sign-in, status and rate limits
- Extension pages can open a workspace settings page for the person
- A ChatGPT sign-in is never refreshed twice at once by two servers

### New

- **Coding accounts of every provider in one API (`/api/coding/accounts`).** A person's Claude accounts and Codex accounts (their ChatGPT connections, held by Socio's server) in one list, with add, rename, remove, sign-in (ChatGPT's device code for Codex), a status check and the rate limits (read live from ChatGPT at most once a minute per account). It takes the same callers as `/api/coding/claude-accounts`, including a service plugin's person-direct call, and those routes stay as they are. `coding_start` takes `account`: a Codex account runs the person's ChatGPT plan on that connection with Codex, a Claude account runs Claude Code on it. See "Coding accounts" in docs/CODING.md.

- **A plugin page can send the person to a workspace settings page.** The bridge's new `open-settings` message (`openWorkspaceSettings` in `@socio/plugin-ui`) shows Settings → Coding, Account → Inference or Platform in the same tab. It accepts only those pages. The tab always goes there, and the page itself decides whether the person may see it, so the plugin learns nothing about their access. See "Settings pages" in docs/PLUGINS.md.

### Changed

- **Chat turns on a person's own ChatGPT plan refresh its sign-in under the connection's refresh lease,** as coding sessions and usage reads do, so two servers never spend the same single-use refresh token.
- **A plan session's model calls use the connection its grant names, and Socio keeps each ChatGPT connection's latest rate limits** (from the answers' headers, or from a live read at most once a minute), for choosing a Codex account in coding (next release).

### Upgrading

- **A new inference table for people's other connections (inference migration 4).** A person may now keep several connections of one subscription kind, each with its own label, sign-in and refresh lease, for Codex accounts in coding sessions (next releases). The first connection of each kind stays where it is, as the person's `default` one, so Account → Inference works as before. The others go in the new `user_inference_named_connections`, sealed like the first. The migration only adds a table, so the previous release keeps working during the deploy.
- **A new inference table for coordinating connection removals across servers (inference migration 5).** `user_inference_connection_claims` records, for each of a person's connections, whether a removal is under way and how many removals there have been, so a sign-in that finishes on another server after a removal stores nothing. The migration only adds a table, so the previous release keeps working during the deploy. The previous release doesn't read the table, so during the deploy only servers on this release coordinate removals.
- **Coding sessions record which plan connection they run on (gateway migration 12).** The migration adds a nullable `planConnection` column to `coding_sessions`; sessions from before run on the person's first connection, as now. It only adds a column, so the previous release keeps working during the deploy.

## v0.67.0 (2026-12-16)

Signing in to a Claude account for coding now shows its link in about a second instead of up to half a minute. This only applies where an operator has turned on subscription coding.

- Claude sign-in shows its link in about a second
- No more waits or false cleanup errors from the coding sandboxes' self-test

### Changed

- **Claude sign-in shows its link in about a second.** The supervisor keeps one sign-in sandbox ready (network, egress and a started gVisor container, holding no one's profile and no credential), so signing in only claims it and launches `claude auth login`; a new one is made in the background. Before, each sign-in made its network and container first, 6 to 10 seconds, and the first one after a start could also wait for the egress self-test (16 to 20 seconds more). The standby counts against `CODING_SANDBOX_MAX`; `CODING_SIGN_IN_STANDBY=off` turns it off. The supervisor logs each sign-in phase with its elapsed milliseconds.

### Fixed

- **No request runs the egress self-test any more.** The self-test runs in the background only: at start, and again after a failure (5 s, then doubling, at most a minute apart; the proxy may start after the supervisor). Until it passes, creating or starting a sandbox or a sign-in answers 503 `self_test_not_ready` at once instead of running the canary inside the request (15 to 40 seconds under gVisor); a request that comes while a background run is finishing waits up to 5 seconds for it.
- **No more "cleanup failed … is not connected to the network" lines.** Removing a sandbox whose network the proxy already left is no longer reported as a failure.

### Upgrading

- **Deploy this release's supervisor image.** It changes what the supervisor runs: one idle sign-in sandbox per site while subscription mode is on (one place under `CODING_SANDBOX_MAX`), and sign-ins now save into the profile volume through a short-lived container with no network. Set `CODING_SIGN_IN_STANDBY=off` on the supervisor to keep none ready.

## v0.66.0 (2026-12-16)

A person can now link several Claude subscription accounts and sign each one in from the web, with no terminal, for coding sessions on their own Claude plan. This stays off unless an operator turns on subscription coding.

- Link several Claude accounts and sign them in from the web, for coding on your own plan (off by default)
- An extension you use yourself can call the routes made for that on your behalf

### New

- **Several Claude subscription accounts per person, signed in from the web (dark).** With `CODING_CLAUDE_SUBSCRIPTION=on`, a person can link up to 10 Claude accounts under `/api/coding/claude-accounts` (list, create, rename, delete, sign in, check) and see only their own; admins see no one else's. Signing in runs unmodified `claude auth login` in a short-lived sign-in sandbox (gVisor, its own internal network, Anthropic's hosts only, no workspace and no Git token), shows Claude's sign-in link, takes the one code, and keeps only the account's email and plan; it times out after 10 minutes and is removed whatever happens. Socio never sees or stores the token, which stays in that account's profile volume, and the server also removes any `sk-ant-` value from the supervisor's answers. `coding_start` takes an optional `claudeAccount`; without it, Socio picks the account that last served the conversation, then the least recently used signed-in one. A person's first account keeps the profile volume subscription sessions already used. Deleting an account cancels its sign-in and removes its volumes, and is refused while a session runs on it. With the setting off, these routes answer 404 `coding.subscription_off`. See docs/CODING-CLAUDE-ACCOUNTS.md.
- **New errors:** `coding.claude_account_not_found`, `coding.claude_account_label_invalid`, `coding.claude_account_limit`, `coding.claude_account_in_use`, `coding.claude_account_deleting`, `coding.claude_account_supervisor_unavailable`, `coding.claude_account_signed_out`, and the sign-in ones: `coding.claude_sign_in_not_found`, `coding.claude_sign_in_code_invalid`, `coding.claude_sign_in_not_awaiting_code`, `coding.claude_sign_in_code_rejected`, `coding.claude_sign_in_canceled`, `coding.claude_sign_in_unavailable` and `coding.claude_sign_in_failed`.

### Changed

- **A person's own use of a service extension now carries a person-direct `obo`.** For a person with `socio-actor-access` off, the app now sends a service extension the actor envelope (`x-cb-actor`) on that person's own requests and sockets; until now it sent none. Its `obo` is a new person-direct `cbob_v2.` token, sealed under its own key, which only the routes that opt in accept (today `/api/coding/claude-accounts`, called with the extension's own identity token and proof, as that person only). An extension's data routes, its actor routes, the data API, app routes and gateway extraction all refuse it. A socio's `obo` still needs the flag and a live grant, and with the flag on nothing changes. See "Person-direct routes" in docs/PLUGINS.md.

### Upgrading

- **Gateway.** Gateway migration 11 (expand only) adds the `coding_claude_accounts` and `coding_claude_sign_ins` tables and `coding_sessions.claudeAccountId`. No older build reads or writes them. The release before runs on both.
- **Run the supervisor at the app's release.** The coding-sandbox supervisor gains the `/sign-ins` and `/profiles` endpoints and sweeps leftover sign-in sandboxes at start, so deploy this release's supervisor image with the app. Nothing turns on unless `CODING_CLAUDE_SUBSCRIPTION=on` (app and supervisor) and `CODING_EGRESS_TUNNELS=on` (egress proxy).
- **Rolling back is safe.** The release before reads only `cbob_v1.` tokens, so it refuses a person-direct `cbob_v2.` token instead of taking it as a person's or a socio's.

## v0.65.0 (2026-12-15)

Extensions can now set up shared views of the data they keep, and their pages can draw dashboards with the workspace's own blocks. Behind the scenes, this release lays the groundwork for coding sessions that run on a person's own Claude plan; it stays off for now.

- Extensions can come with ready-made shared views of their data (CB-451)
- Extension pages can show dashboards that look and work like the workspace's (CB-452)
- Groundwork for coding sessions on a person's own Claude plan, off by default

### New

- **Default shared views from an extension's manifest (CB-451).** A `write` dataset need's table may list `views`, in the dataset views contract's shape with a stable `key` and no id or version; they are checked when the manifest is read, and read needs may not declare them. Install, enable and update create each declared view the extension hasn't created on that table before, as a shared view owned by `plugin:<id>`, with a `view_create` audit line. Each view is created once: an admin's edit stays, a deleted view isn't recreated, and a key a later manifest drops leaves its view. A view that no longer fits the real table is skipped and logged, never failing the install. Views grant no access, so the update review doesn't list them. See "Default views" in docs/PLUGINS.md.
- **Dashboards on extension pages (CB-452).** `@socio/plugin-ui/blocks` now has `DashboardBlocks`, the same drawing the workspace's Dashboards page uses, and `Dashboard`, which runs a definition through `queryHost` (or a custom runner), reruns when its settings change, shows a failed run once with a retry, and refuses a run that answers for other settings than the page asked for. The workspace's Dashboards page looks and works as before. See docs/PLUGINS.md.
- **Coding sessions on a person's own Claude subscription (dark).** With `CODING_CLAUDE_SUBSCRIPTION=on` on the app and the supervisor, `coding_start` takes `model: subscription:claude[:opus|sonnet|haiku]` and runs Claude Code in a gVisor sandbox on the person's own plan. Socio never reads, stores or forwards the sign-in: it lives only in that person's profile volume, which the supervisor creates but never reads, and the supervisor removes recognizable Anthropic credentials from every command's output. That is not a wall inside the sandbox: the repository's code runs as the same user as Claude Code, can read the sign-in, and can still send it out through the sandbox's other allowed paths (Anthropic's hosts, a Git push, a registry request), as deployment/coding/README.md explains. The session's gateway token covers Git only, and the egress proxy opens HTTPS tunnels only to Anthropic's hosts and to the hosts an admin allows for that person (`GET`/`PUT /api/gateway/subscription-network/:personId`, closed by default, audited). Token usage and budget show as not tracked for these sessions. The one-time interactive sign-in isn't built yet. See deployment/coding/README.md.

### Fixed

- **Coding sandboxes work on Docker 29.** Three older bugs in the coding-sandbox supervisor stopped every sandbox on Docker 29, API-key ones included: the mount check failed because Docker 29 leaves `"ReadOnly": false` out of an inspected container's mounts; the self-test failed because Docker 29 no longer reserves the sandbox network's gateway address, so the network spec now sets it; and command runs failed or hung because the supervisor's runtime answers Docker's exec upgrade differently, so the supervisor now attaches to execs on Docker's socket itself, with a 30 s start timeout. Subscription prompts also leave out web fetch and search, as API-key prompts do.

### Upgrading

- **Data.** Data migration 23 (expand only) adds the `data_plugin_views` table. No older build reads or writes it. The release before runs on both; no setting to apply.
- **Gateway.** Gateway migration 10 (expand only) adds `coding_sessions.subscription`, `coding_sessions.proxyTunnels` and the `coding_subscription_network` table. No older build reads or writes them. The release before runs on both.
- **Coding sandboxes.** The supervisor image changes (the Docker 29 fixes). Subscription sandboxes stay off unless you set `CODING_CLAUDE_SUBSCRIPTION=on` (app and supervisor), `CODING_CLAUDE_MANAGED_SETTINGS` (supervisor, an absolute host path to the managed settings file), `COMPUTER_RUNTIME=runsc`, and `CODING_EGRESS_TUNNELS=on` (egress proxy), and deploy this release's `socio-coding` image and a new coding egress proxy image (`company-brain-coding-egress`): an older proxy refuses every CONNECT and doesn't know the tunnel setting. The release workflow doesn't publish the proxy image; build it from this release's tag with `scripts/build-images.mjs` (target `coding-egress`). With the defaults nothing changes for API-key sandboxes.

## v0.64.0 (2026-12-14)

Plugins are now called Extensions, Discover shows one simple list, and the server no longer freezes for a few seconds during backups, upgrades and health checks. Approval requests now reach your phone, and the old calendar extension is gone: use a dataset's calendar view instead.

- Plugins are now called Extensions, and Discover is one list
- Approval requests reach your phone when you're not in the chat (CB-114)
- No more short freezes during backups, upgrades and health checks
- The calendar extension is removed: use a dataset's calendar view (CB-254)

### Breaking

- **The calendar extension is removed (CB-254).** Dataset views' calendar layout replaces it: keep events in a dataset and add a calendar view. Its page, tools (`list_events`, `create_event`, `update_event`, `delete_event`), subscription links and its `plugins:calendar:*` connected-agent scopes are gone. An instance that still has it installed lists it under **Extensions → Installed** with nothing to open; an admin uninstalls it there.

### New

- **Approval requests on your phone (CB-114).** When a socio asks you to approve something and you aren't looking at the chat it asked in, your push devices get "<socio> needs your approval" with the request's one line, opening the request's page. Only you, the person who decides it, are told. Once you approve or deny it, anywhere, or it expires, a second push with the same tag says so, so the first one is replaced. Each request sends each of these once, across retries and restarts. The request's words follow your notification choice and the workspace's "Show message text in notifications" policy; Telegram keeps its own approval message.

### Changed

- **Plugins are now called Extensions.** The sidebar, the Extensions page and an extension's admin page, its settings, dialogs and messages, Settings, the help center, issue components (**All extensions**), the connected agents' consent screen and the phone app say Extensions. Nothing else changes: addresses (`/plugins`), the API, `PLUGIN_*` settings, manifests and the `@socio/plugin-ui` package keep their names, and so do the server's API error messages.
- **Extensions → Discover is one list.** It shows everything this instance's catalog offers once, installed extensions first and then by name, each with its install state and **Details**, and the search narrows it. The featured category cards (Scheduling, Publishing, Analytics) and the repeated Popular and Recently added rows are gone, and so is `CategoryCard` from `@socio/plugin-ui`, which nothing else used.
- Settings → General → The Socio app on phones no longer shows the **Require the app lock** switch, until the Socio app enforces the lock. Nothing else changes: a workspace that turned it on keeps it, `AUTH_APP_LOCK` and `PATCH /api/settings` `appPolicy.appLock` still set it, and the workspace manifest still gives it to the app.

### Fixed

- **Plugin pages take the workspace's palette, not only light or dark, and keep it after they reload.** A plugin's frame got only light or dark, so a plugin showed the Socio colors in a workspace (or for a person) on Erden, Erden Glass, Plum or any other palette. The workspace now also sends the palette, in a new bridge message (`palette`, with `themeId`), right after `theme`, and `@socio/plugin-ui` sets it as `data-theme` on the plugin page; a person's own palette or light and dark choice reaches open plugin pages at once. Both are sent again every time the plugin page says it is ready, so a page that reloads no longer falls back to light in a dark workspace (CB-419). Plugin pages built on `@socio/plugin-ui` also get a thin scrollbar, as the workspace's main content area has, instead of the browser's thick one. The `theme` message is unchanged, so plugins built before this keep following light and dark; rebuild a plugin with this release's `@socio/plugin-ui` for palettes and the scrollbar. See docs/PLUGINS.md, "Theme and palette".

- **Writes no longer freeze the server while another process holds the database's write lock.** A write that met the lock (held by the other task during an upgrade, by Litestream, or by a backup tool) waited for it on the server's main thread for up to 5 seconds, and nothing else was answered meanwhile, health checks included: that is what failed CBN's v0.62.0 to v0.63.0 upgrade for 6 seconds. Writes on the app's own tables, the leader lease, the runtime heartbeat, the scheduler and job runs now wait for the lock in the background, for up to 10 seconds, and then fail with a clear error, having written nothing, instead of hanging; records nothing waits for (audit lines, usage stamps) wait up to 2 minutes in all, in order, and a data token's revocation keeps trying until it lands. A data token or a mini app's launch code is handed out only once it is stored, so the other task accepts it at once; if it can't be stored, the request that asked for it fails instead. Once it serves, the server's shared connection no longer waits on the lock at all. Sign-in's and the turn runner's own direct writes still wait as before. A synchronous transaction that waited says so in the stall's log line (`blocked by write lock wait: …`). Because the old task is the one that must not freeze, the first upgrade this protects is the one _from_ this release. No setting, migration or image change is needed beyond the new app image.

- **The health check's background refresh no longer stalls the server.** Every 10 seconds at most, `/healthz` refreshes the details it reports (the data key's state, missing dataset files, the continuous copy's level). That refresh counted every sealed file and unsent reply report, opened every workspace dataset's file and listed Litestream's replica on the server's main thread, which on a large or busy site held everything else up for seconds. Those scans now run in a background worker or as background file reads, so requests keep being answered while they run; `/healthz` itself still answers from memory. Admins' setup page reads the same way. No setting, migration or image change is needed beyond the new app image.

- **Scheduled backups no longer freeze the server for a few seconds.** After copying the database, a scheduled backup removed the unsealed copy, copied the stored files and removed the oldest backup it no longer keeps in one go, and the server answered nothing else until that was done. On a large database on a slow disk this took 2 to 3 seconds at every backup. These steps now run in the background, and the server keeps answering. The backups are the same files, with the same names and permissions. No setting or migration change is needed.

- **A plugin's first install no longer fails on a network Swarm hasn't finished creating.** Swarm reports a new overlay network with no driver for a moment after it creates it. The socket proxy kept that first answer for as long as it ran, so it refused to attach the plugin's network to the infra services ("Only an internal <prefix>-net-<id> overlay can be attached or detached.") on that install and on every retry until the proxy restarted. The proxy now keeps only a network lookup that names a driver, and forgets the lookups of a request it refused, so a retry asks the engine again. The apps runtime also waits, up to 10 seconds, for a new plugin network to report its driver before it attaches it. No setting, migration or image change is needed beyond the new images.

### Upgrading

- **`PLUGIN_CATALOGS` with `bundled:calendar` or `-bundled:calendar` still boots.** Socio logs one warning and ignores the entry; drop it from your settings. Any other unknown bundled id still refuses to boot. Nothing is migrated: the calendar's tables (`calendar_events`, `calendar_feeds`) stay where an install made them, so the previous release still runs on the database after a rollback, and boot logs that the database has a `calendar` migration this build doesn't know.

- **Notifications.** Notifications migration 3 (expand only) adds the `notification_approval_pushes` table and its index. No older build reads or writes it. The release before runs on both; no setting to apply.

## v0.63.0 (2026-12-07)

Dataset views on the web can now show and edit people and files: pick a person from the workspace directory, and add, view and remove files in a cell. This is still behind the dataset-views dev flag, so most workspaces see no change.

- People and files in dataset views (CB-451)

### New

- **People and files in dataset views on the web (CB-451, behind the `dataset-views` dev flag).** A person or people cell, a person filter and the new-row form pick from the workspace's directory as you type, a page at a time; a deactivated person is shown as such and never offered, and an id nobody has reads "Unknown person". A file cell shows its files by name and type, images with a small picture, and opens them through the dataset's download route. Where the rows can be edited, files are added from the file picker or by dropping them, with their progress shown, and removed one by one; a file that is too large, of a type datasets don't take, or one upload too many is told by name.

### Upgrading

- **Dashboards.** Dashboards migrations 1 and 2 (expand only) add the `dashboards`, `dashboard_versions` and `dashboard_state` tables, and the `updatedVia` and `savedVia` columns on the first two. They run at startup on every site, whatever the flags. The release before runs on both; no setting to apply.
- **Plugin grants.** Data migration 22 (expand only) adds the `data_plugin_grants` table and its two indexes. No older build reads or writes it. The release before runs on both; no setting to apply.

## v0.62.0 (2026-12-04)

Intake tokens can now put screenshots on the board cards they file, and charts use colors that people with color blindness can tell apart, in every palette. In the Socio app you can select part of a message to copy or share it. Query specs also run on analytical tables, and most of the rest prepares dataset views, which stay off for now.

- Screenshots on intake cards
- Color-blind-safe chart colors in every palette
- Select part of a message in the Socio app
- Query specs on analytical tables (CB-452)

### New

- **Query specs on analytical tables (CB-452).** `POST /api/data/specs/run` now runs a spec on an analytical table as well, compiled to DuckDB and run in the analytics process under its limits, with the same answer as the same rows would give in a transactional table: windows and time zones, comparison windows, running values, segments, totals and unverified rows. Anyone who may read the dataset may run one, as themselves and only through a spec (at most 30 a minute each); raw DuckDB SQL stays with the plugin and admins. Removing a select option now counts the analytical rows that still use it, as it does for transactional ones. (#157)
- **Images on an intake token's cards.** An intake token can now add images to the board card of a row it filed, such as the screenshots that came with a form: `POST /api/data/datasets/:id/tables/:table/rows/:key/attachments` with a PNG, JPEG or WebP image of up to 5 MB as the body, at most 5 a row. Sending the same image again changes nothing, and an image sent before its card is filed goes on the card once it is. Only for a row of the token's own table, named by its primary key, and each image counts toward the token's budget. (#167)
- **Select text in the Socio app.** Press and hold a message, yours or a socio's, and choose **Select text** to pick just part of it, such as a link, and copy or share that. It comes with the next Socio app update. (#175)
- **Dataset views (CB-451, behind the `dataset-views` dev flag).** A table in a dataset can be shown as saved table views, shared or personal, with filters, sorts and groups, and edited in place on the web: change a cell, add a row, and export what the view shows as CSV. Every refusal has a code and translated words. Only where dev features are on. (#158, #159, #162, #164, #171, #174)
- **Dataset query timings on Health (CB-452, behind the `data-source-timings` dev flag).** Operations → Health gains a Data sources panel for admins: how fast dataset queries answer, how many failed or timed out, and the slowest sources. Queries are timed on every site; only the panel is behind the flag. (#160)
- **People and files for dataset views, on the server (CB-451, behind the `dataset-views` dev flag).** `GET /api/people` lists the workspace's active people by name for a person field's picker (searched with `q`, paged with `limit` and `cursor`), and `POST /api/people/lookup` names up to 500 ids, deactivated people included; neither lists service accounts. A person field takes only an active person. `POST /api/data/datasets/:id/files` uploads a PNG, JPEG, GIF, WebP or PDF (checked by its content, within the per-file limit and the owner's quota, at most 60 a minute per person) into the dataset's own attachments, by people who may write it, and `GET /api/data/datasets/:id/files/:fileId` serves one only to people who may read that dataset, with `nosniff` and a sandboxing CSP. A file field, from a view, a token, a plugin or a socio's insert, names only files uploaded to its dataset. (#174)

### Changed

- **Chart colors that people with color blindness can tell apart.** Every palette, light and dark, now uses the same five chart colors, checked for color blindness and for contrast against each palette's cards. Status colors (good, warning, bad) are unchanged. (#165)
- **The Socio app is getting ready for other languages.** The sign-in screens and Settings now read their words from translatable text, and the app can fetch translations from its workspace. It still shows English everywhere, and the new language picker in Settings appears only once a second language is ready. It comes with the next Socio app update. (#166, #168, #170)

### Fixed

- **Grouping negative numbers by a step.** A query spec grouping whole numbers by `{ "step": 50 }` put -12 in the 0 group; it now goes in the -50 group, as fractions already did. (#157)
- **An intake card always names its own row.** When a token added a row without a key to a table that has its own column called `rowid`, the card could name another row. (#167)

### Upgrading

- **Dataset views.** Data migration 19 (expand only) adds the `data_views`, `data_view_drafts` and `data_view_recent` tables, and operations migration 5 (expand only) adds the `data_query_runs` table. The release before runs on both; no setting to apply. (#158, #160)
- **Images on intake cards.** Data migration 20 (expand only) adds the `tableName` and `rowKey` columns to `data_intake_cards` and the `data_intake_attachments` table. The release before runs on both; no setting to apply. (#167)
- **Dataset attachments.** Data migration 21 (expand only) adds the `data_dataset_files` table. The release before runs on both; no setting to apply. (#174)

## v0.61.0 (2026-12-01)

Socio can now take on one of seven palettes, chosen in Settings, while the classic look stays the default. Notifications, sign-in emails and the Telegram bot speak each person's language, and every error message can now be translated. Local backups are sealed with the data key, and the Socio app can reorder its workspaces.

- Seven opt-in palettes, light and dark (CB-561)
- Notifications, emails and the Telegram bot in each person's language
- Every error message can be translated
- Sealed local backups
- Reorder workspaces in the Socio app (CB-590)

### New

- **Appearance: seven palettes, light and dark (CB-561).** A new Appearance card in Settings → Workspace sets the workspace's default palette, and the one in Settings → Account, or the account menu's Theme item, sets your own palette and color mode (light, dark or the system's). Seven palettes are on offer, among them Erden Glass. The classic Socio look stays the default, exactly as before, until a person picks their own palette or an admin sets one for the workspace; members without their own choice follow the workspace's palette. Underneath, the web now uses the Erden UI components. (#77, #154)
- **Reorder workspaces in the Socio app (CB-590).** With two or more workspaces, press and hold one in the Workspaces drawer and choose **Reorder workspaces**, then drag each by its handle and tap **Done**. The order is kept on the phone, switching workspaces never moves one, and a new workspace goes at the end. It comes with app 0.2.11. (#149)
- **Throwaway previews for contributors.** `pnpm preview up --pr N` (or `--ref R`, or `.` for the working tree) builds and runs a disposable Socio with demo content on any Linux or macOS machine with Docker, so a change can be clicked through before it merges. `ls`, `update`, `reset`, `logs`, `down` and `prune` manage them; docs/SETUP.md, "Preview environments", lists its settings. It adds nothing to a deployment. (#148)

### Changed

- **Local backups are sealed with the data key, and the backup volume keeps 3 runs.** With `DATA_ENCRYPTION_KEY` set, each backup's database copy (`company-brain-….sqlite.sealed`) and dataset copies in `userdata-…/` are sealed under it (the database once its integrity is checked), in the same format as the off-site copy, which now sends them as stored. The backup the migrations take at startup is sealed too. `BACKUP_DIR` keeps the newest `BACKUP_LOCAL_KEEP` runs (default 3), while the off-site copy still keeps `BACKUP_KEEP` (default 14). `BACKUP_LOCAL_SEAL=false` keeps writing plaintext copies. Backups taken before still list, prune and restore. `backup-cli open <backup> <output>` restores any of them: a sealed or plaintext database copy, or a whole `userdata-…` run with its datasets opened. It says which data key a sealed backup needs when the one set can't open it. `backup-cli seal-local --apply` seals the older plaintext copies in place, checking that each opens to the same bytes before it removes the plaintext. (#140)
- **Notifications in the recipient's language.** Push, Telegram and in-app notifications are written in the language the person chose in Settings → Language, and in English otherwise. (#138)
- **Sign-in and account emails in the recipient's language.** Sign-in links and codes, password resets, address confirmations, admin password links and the Google and Apple link emails use the account's language, or the browser's when there is no account yet. Each email now has an HTML part as well as plain text. (#150)
- **The Telegram bot speaks your language.** Its own messages (linking, commands, buttons, job progress, refused or failed turns, sign-in codes) follow a linked person's language, or Telegram's language for anyone else; in a group each sender is answered in their own. Room previews and Telegram captions are no longer cut in the middle of an emoji or accented letter. (#146)
- **Every error message can be translated.** Every error the server sends now carries a code, so the web shows it in your language when a translation exists, and the English as before otherwise. The sign-in screens and Settings → Account also translate the sign-in service's own messages (a wrong password, an expired link). Error messages load per feature, so a screen fetches only the ones it can show. The English text and the answers older apps read are unchanged. (#125, #127, #129, #131, #132, #134, #136, #143, #151)
- **Schedules say when they run in your language.** A schedule's page words its timing ("Every weekday at 09:00") in the reader's language, with weekday and month names from the browser. (#144)
- **New source text reaches translators sooner.** Strings merged to main go to the translation app within minutes instead of hours, and more Latin American Spanish translations from the app are in. (#133, #155)
- **The passkey and SSO sign-in in the Socio app looks like the web's (CB-589).** It is a full-width **Sign in with a passkey** or **Sign in with SSO** button, with a single "or" before the email and password form. It comes with app 0.2.11. (#147)

### Fixed

- **Signing in with Google or Apple on the website no longer sends you back to the sign-in page.** The "Finishing signing in" page no longer shows a Continue button right away. Clicking it while the page was still working started a second attempt, which was turned away. The button now appears only after 10 seconds, for browsers that don't move on by themselves. If the same sign-in finishes twice in a browser it already signed in, for example after Back or a reload, you go on to where you were headed. Finishing a sign-in also no longer stalls the server for 5 seconds and fails while other work is saving to the database. (#145)
- **The app no longer offers a redundant Continue button.** A workspace's manifest offers the web sign-in window only when the web has a way in the app lacks (passkeys or a sign-in provider), so where passwords are the only way in, the app shows just its own form. (#135)
- **Password reset and address confirmation no longer reveal whether an account exists.** Those emails are now written and sent after the answer, so the answer takes the same time whether or not the address has an account. A failed send is logged without the address or the link instead of turning into an error answer. (#153)
- **No more raw text keys on screen.** When a page's words failed to load, some parts of the web (the getting-started offer, for example) showed keys such as "offer.title". They now wait for real words, fall back to English, and retry on the next page. (#152)
- **Links in a socio's reply open on Android.** Tapping a link in a reply did nothing on Android: a page link now opens the page in the Socio app, and an outside link the browser, as on iPhone. It comes with app 0.2.11. (#139)

### Upgrading

- **Local backups: fewer kept, and sealed.** The first backup after upgrading prunes `BACKUP_DIR` to the newest 3 runs; set `BACKUP_LOCAL_KEEP=14` first to keep the old local retention. With `DATA_ENCRYPTION_KEY` set, new local copies are `….sqlite.sealed`: anything that reads `BACKUP_DIR` directly (restore scripts, snapshot listings) must accept that name and open the file with `backup-cli open`, or set `BACKUP_LOCAL_SEAL=false` until it does. The optional updater checks the pre-update backup's name, so update the updater image along with the app, or the next guided update is refused. Optionally run `backup-cli seal-local --apply` to seal the existing plaintext copies now. Keep `DATA_ENCRYPTION_KEY_PREVIOUS` after a key rotation while backups sealed under the old key remain. (#140)
- **Website sign-in flows.** Auth migration 21 (expand only) adds nullable `resultHash` and `sessionHash` columns and an index to `auth_social_web_nonce`. The release before runs on it; no setting to apply. (#145)
- **Building from source.** The web build now installs `@erden-sh/ui` from the public npm registry, pinned in the lockfile. Release images need nothing new. (#77)

## v0.60.3 (2026-11-30)

Model backends use the Responses API by default, so OpenAI's newer models can call tools while reasoning. More pages, the sidebar, search and Issues' error messages are translatable.

- Model backends talk to the Responses API by default; Chat completions is a setting away
- More of Socio is translatable, including error messages

### Changed

- **More of Socio speaks your language.** What's new, Dots, Agents, Learning, Memories, Onboarding, Docs and Help, every module's title and badges, the sidebar, and the search palette are translatable. Search also matches English words in every language.
- **Error messages can be translated.** Server errors carry a code the app translates when your language has it, and otherwise show the English as before. Issues is the first area moved over.
- **The release workflow can be tried without publishing.** Only plain vX.Y.Z tags publish a release or copy images to the public registry; a manual run builds everything as a dry run.
- **Model backends talk to the Responses API by default.** OpenAI-compatible backends use `/responses`, which OpenAI's newer models need for tools with reasoning (for example gpt-6-luna). Chat completions is still there for providers that don't support Responses: set API to Chat completions in Models, or `OPENAI_WIRE_API=chat`.

### Upgrading

- **Backends switch to the Responses API.** Every OpenAI-compatible backend without its own API setting, which is every existing one, now calls `{base URL}/responses` instead of `/chat/completions`; titles, chat names, triage, classification, Learning and research follow it. Nothing needs setting for that, and no migration runs. After upgrading, click **Test** on each backend: it now also checks the provider's `/responses` (vLLM and OpenAI have it). To stay on Chat completions, set **API → Chat completions** on that backend in Settings → Platform, or set `OPENAI_WIRE_API=chat` for every backend without its own setting (and research); unset, empty or `responses` keep the Responses API, and any other value stops the server at startup. `TITLE_MODEL_OPTIONS` keeps working: `{"chat_template_kwargs":{"enable_thinking":false}}` still turns Qwen's thinking off on vLLM.
- A backend saved with a provider that has no Responses API (Gemini's OpenAI-compatible endpoint, for example) needs API → Chat completions in Settings → Platform after upgrading to v0.60.3.

## v0.60.2 (2026-11-29)

Upgrades no longer take a site down while the new version migrates its database: the health check no longer reads the database.

- No downtime when an upgrade migrates

### Fixed

- **Upgrades no longer take a site down while the new version migrates.** The container health check no longer reads the database, so a migration in the new version can't make the old one look unhealthy and get stopped early.

## v0.60.1 (2026-11-29)

Socios using Gemini can use tools, and every release image now runs on ARM servers as well as x86 and is published to a public registry. Android apps older than 0.2.10 are asked to update.

- Gemini tool calls work
- Release images for ARM servers
- A public image registry, dcr.socio.sh
- Android recommends app 0.2.10

### Changed

- **Release images now run on ARM servers too.** Every image is built for both amd64 and arm64 (for example AWS Graviton) under the same tag.
- **Release images are also published to a public registry,** dcr.socio.sh, with the same digests, so servers can pull them without a GitHub login.
- **Socio on Android recommends app 0.2.10.** Android apps older than 0.2.10 are asked to update: they see the update banner, which can be dismissed; nobody is refused.
- **More of the web is ready for other languages.** The Computers, Ask, Telegram and Voice pages, charts and long lists, and the role names now take their words from the translation files. Everything is still English.

### Fixed

- Socios using Gemini can use tools: Socio now keeps the signature Gemini attaches to each tool call.

### Upgrading

- **Tool call signatures.** Runs migration 6 (expand only) adds the nullable `agent_runs.toolCallExtras` column, where a turn keeps the signatures for a later turn that sends the same tool calls back. The release before runs on it; no setting to apply.

## v0.60.0 (2026-11-29)

Google and Apple sign-in now link themselves to your account when your email matches, with a code for company addresses. The sign-in page gets a brand panel, and forms on other sites can add rows to a dataset with an intake token.

- Google and Apple link themselves by email
- A code for company and school addresses
- A brand panel on the sign-in page
- Intake tokens for outside forms

### New

- **Intake tokens for outside forms.** An admin can make an intake token in Settings → Data API for a form on another site, such as a sponsor inquiry form. It may only add rows to one table of one company dataset, and it skips a row that is already there instead of changing it. It doesn't expire unless you give it an expiry, and it stops if its maker is no longer an admin. If you turn it on, each new row also files a card on the Improvements board.

### Changed

- **Google and Apple sign-in link themselves to your account when your email matches.** If you sign in with Google or Apple for the first time and that account has the same verified email as your Socio account, it is linked and you are signed in, so you no longer have to link it under Settings first. This happens only where Google or Apple is the authority for the address (Gmail, a Google Workspace domain, iCloud), only when your own Socio email is verified, and only on servers that can send email: you get an email saying it was added and how to remove it, and the link works only once that email went out. It never makes an account, and the access policy's switches still apply.
- **Google and Apple sign-in for other email domains, with a code.** When your Socio email is at a domain Google or Apple doesn't run (a company or school address, for example), signing in with Google or Apple for the first time now emails a 6-digit code to that address. Type it on the sign-in page, and the sign-in is added to your account and you are signed in. The code works for 10 minutes; if it wasn't you, ignore the email. The Socio app can do the same once its next version supports it; until then it keeps asking you to link the account in Settings.
- **A brand panel on the sign-in page.** On wide screens, the sign-in page and the code screen now show a panel beside the form with the workspace's logo and name and one item each time: a quote or a short fact about AI at work, with its source. Phones and narrow windows keep the page as it was.
- **More of the web is ready for other languages.** The Data, Media, Coding and Operator pages now take their words from the translation files. Everything is still English.
- The Socio app shows the email code screen for Google and Apple sign-in, with boxes that send the code on the last digit, **Send a new code** and **Sign in another way**. It comes with app 0.2.11.

### Upgrading

- **Automatic Google and Apple links.** Auth migration 19 (expand only) adds the `auth_social_pending_link` table, where a link waits while its notice email is sent. The release before runs on it; no setting to apply.
- **Email codes for Google and Apple links.** Auth migration 20 (expand only) adds nullable columns to `auth_social_pending_link` for the code's challenge. The release before runs on it; no setting to apply.
- **Intake tokens.** Data migration 18 (expand only) adds the `data_intake_tokens` and `data_intake_cards` tables, and issues migration 17 (expand only) adds the `issues.filingKey` column with its unique index. The release before runs on both; no setting to apply.

## v0.59.1 (2026-11-28)

The sign-in page is cleaner: every button the same size, Google and Apple with their logos, and Socio's mint. Signing in with Google or Apple on the website no longer stops on a blank page.

- A cleaner sign-in page
- Google and Apple buttons with their logos
- No more blank "Finishing signing in…" page

### Changed

- **A cleaner sign-in page.** Every button on the sign-in page is now the same size, with its icon and words centered: **Sign in with a passkey** (now with a key icon), **Continue with Google** and **Continue with Apple** (with their logos), then an "or" before email and password. **Sign in** is in Socio's mint instead of the old purple, and the line about invitations under **Forgot password?** is gone. **Settings → Account** shows the Google and Apple logos on their Link and Unlink buttons.

### Fixed

- **Continue with Google** and **Continue with Apple** on the sign-in page showed as plain text instead of buttons.
- After choosing a Google or Apple account, the website could stop on a plain white "Finishing signing in…" page until you clicked **Continue**. It now goes on by itself, even without JavaScript, and looks like the rest of Socio.

## v0.59.0 (2026-11-28)

You can now sign in to the website with Google or Apple, on deployments connected to Socio's cloud. The code in Add a device goes in boxes, the Socio app can remove a workspace from the device, and more of the web is ready for other languages.

- Sign in with Google or Apple on the website
- Add a device's code in boxes (CB-575)
- Remove a workspace from the Socio app with a long press (CB-573)
- More of the web ready for other languages

### New

- **Sign in with Google or Apple on the website.** The sign-in page offers **Continue with Google** and **Continue with Apple** for people who linked one of those accounts, and anyone signed in can link or unlink Google and Apple under **Settings → Account**, so a link works on the website and in the Socio app alike. It goes through Socio's sign-in page at auth.socio.sh, so the server still holds no Google or Apple client id; as in the app, it finds only an account that linked that Google or Apple account and never makes one. It needs the cloud connection with `social:verify` and the cloud's website flow, and a provider shows only while the cloud offers it for the web. The access policy keeps one switch per provider, now named **Google (app and website)** and **Apple (app and website)**.

### Changed

- **More of the web is ready for other languages.** Schedules, Runs and Activity, Plugins and Apps, and the account menu now take their words from the translation files. Everything is still English, and every string now carries a note telling translators what it is and where it appears.
- **Remove a workspace from the Socio app (CB-573).** Press and hold a workspace in the Workspaces drawer to remove it from this device, after a question that says what goes and what stays; the open one also offers Settings. Workspace logos follow the workspace's branding. It comes with app 0.2.10.
- In **Add a device**, the code from the new device now goes in six boxes, three and three, instead of one plain field. It still sends itself on the last digit or a paste, and a pasted "123 456" or "123-456" still works (CB-575).

### Upgrading

- **Website sign-in with Google and Apple.** Auth migration 18 (expand only) adds the `auth_social_web_nonce` table. The release before runs on it; no setting to apply. The buttons show only on deployments connected to Socio's cloud, and only while the cloud offers a provider for the web.

## v0.58.0 (2026-11-27)

Socios on self-hosted thinking models answer again instead of failing on almost every turn. More of the web is ready for other languages, and the Socio app can report a socio's reply.

- Self-hosted thinking models no longer fail their turns
- More of the web ready for other languages
- Report a socio's reply from the app (CB-382)

### New

- **Report a socio's reply from the Socio app (CB-382).** When the workspace shares AI reply reports, a thumbs-down on a socio's reply in the app opens the same confirmation as the web's: a reason, an optional note and what goes to Ingenio, with a notice if the workspace's consent changed in the meantime. A thumbs-down given offline offers **Report it now?** once the phone is back online, and **Shared with Ingenio** appears once the report is sent, even while the chat stays open. It comes with app 0.2.10.

### Changed

- **More of the web is ready for other languages.** Rooms and Spaces, issues and approvals, Operations and pages now take their words from the translation files, loaded per page. Everything is still English, with small changes: counts say "1 turn" rather than "1 turns", durations and times read like "3.2 sec" and "4 minutes ago", and "labelled" is now "labeled".
- The Socio app's Update Socio screen now covers the whole screen, edge to edge, in light and dark. It comes with app 0.2.10.

### Fixed

- Socios on self-hosted thinking models no longer fail with "Socio could not complete this request" when they think and then use a tool without writing anything in between. The run had failed with "Cannot send 'REASONING_MESSAGE_END'… Start a reasoning message with 'REASONING_MESSAGE_START' first", because two libraries both closed the model's thinking. Socio now closes it exactly once and starts a new one for thinking that comes later.
- Accounts created in the same instant are listed in the order they were added, in the admins' roster and the sign-in list.

## v0.57.1 (2026-11-27)

The release v0.57.0 was meant to be, with its coding sandbox image building again. iPhones are now pointed at app 0.2.9.

- Everything in v0.57.0: folder fixes, quote reply on the web, the groundwork for other languages and for Google and Apple sign-in
- The coding sandbox image builds again

### Changed

- **Socio on iPhone recommends app 0.2.9.** iPhones on an older app see the update banner, which can be dismissed; nobody is refused. Android stays as it was until 0.2.9 can be installed there.

### Fixed

- The coding sandbox image builds again: v0.57.0's failed because the new translations package was missing from its build. A test now checks that every package the build compiles is in it.
- The Add a device page on link.socio.sh points to the app's own QR scanner again: open Socio, go to Add a workspace and tap Scan the QR code from Socio on a computer (CB-566).

## v0.57.0 (2026-11-27)

Folders keep their hidden text out of search and out of what a socio is told, and the web gets quote replies, matching the app. Behind the scenes, Socio is ready for other languages and for Google and Apple sign-in in the app, both off until switched on.

- Folders: search by title only, and no Ask about this page (CB-426)
- Quote reply on the web (CB-571)
- Groundwork for Socio in other languages
- Server side of Google and Apple sign-in for the app (CB-570)

### New

- **The groundwork for Socio in other languages.** A new `@socio/i18n` package holds the strings and the shared i18next setup; the server serves the dictionaries from its own build at `/i18n/manifest.json` and `/i18n/<locale>/<ns>.<hash>.json` (public, cached for good, never fetched from anywhere), and pages render in the person's locale: their saved preference, then a `socio_locale` cookie, then the browser's languages. `PATCH /api/preferences` takes `locale` (a supported locale, or null to match the device). Everything is still English: Settings › Language appears once a second language is translated. See docs/I18N.md.
- **The server side of Google and Apple sign-in for the Socio app.** The app can sign people in with Google (iOS and Android) and Sign in with Apple (iOS), for accounts that linked one first; nobody gets an account this way, and an email never finds one. It works when the server is connected to Socio's cloud services, which verify the sign-in: a self-hosted server needs no Google or Apple setup, and holds no client ids. Each sign-in carries a single-use nonce from this server, so it can't be replayed on another. Admins can turn either off under Settings → Access, and unlinking one ends the sessions it made. For deployments: there are no new settings, and `AUTH_OAUTH_PROVIDERS` can no longer name a provider `google-native` or `apple-native` (the server refuses to start with either). The app's buttons come in a later app release (CB-570).
- **Quote-reply on the web.** Reply, first under a socio's reply in a chat or room and under anyone's message in a room, quotes it above the message box ("Replying to …", with × to remove it); the message goes with the quote in front, in the same format as the Socio app's, and the draft keeps the quote. A quoted @name mentions no one, and a command after a quote is sent as words (CB-571).

### Fixed

- Search no longer finds a folder by words that are only in its hidden body, on the web, in MCP or in a socio's page tools: a folder matches by its title only, and turning it back into a page makes its text searchable again (CB-426).
- A folder on the web no longer offers **Ask about this page**, in the page chat or in the ⌘J Ask panel, which asks there as on a screen with nothing shared. When a socio is asked about a folder, it's no longer handed the folder's hidden text: it gets the folder's name and the titles of what it holds. A socio can still open a folder's text on purpose with its page tools, as it needs to in order to edit it or turn it back into a page. Both come back when a folder is turned into a page (CB-426).

## v0.56.0 (2026-11-26)

A Space's pages can now live in folders, and the Socio app tells you plainly when a workspace needs a newer version. Admins can also share AI reply reports with Ingenio; it stays off until they turn it on.

- Folders in Spaces (CB-426)
- Update Socio when a workspace needs a newer app (CB-553)
- AI reply reports, off until an admin turns them on (CB-382)
- A simpler Add a device dialog on the web (CB-567)

### New

- **Organize a Space's pages in folders (CB-426).** **New folder**, next to **New page** in the library and inside every folder, asks for a name and makes a folder where you are. A folder shows its name and what it holds, never a body, and opens to its contents even when empty, from **All pages** too. Any page can become a folder with **Turn into folder** in its menu and go back with **Turn into page**: its text is kept, only hidden while it is a folder. Folders keep their place through moves, exports and imports, match search by their title, and socios can make and switch them with the page tools.
- **See the cloud connection on the Platform page (CB-559).** A new **Cloud connection** card shows admins whether this server is connected to Socio's cloud services, its deployment id and mode, what it may use, and when it enrolled and last synced. If the key was revoked or the stored identity can't be opened, the card says so and what to do. See Cloud connection in docs/SETUP.md.
- **AI reply reports (CB-382).** Once admins turn on sharing, a thumbs-down that the person confirms, with a reason (offensive, harmful, wrong or other) and an optional note, goes to Ingenio's reports collector. It carries the reply and the message it answered, redacted and cut to size, and never the person's name, email or ids. Reports wait in an outbox and are sent once a minute, with retries. Removing the thumbs-down before a report goes withdraws it, and turning sharing off drops everything not yet sent. On the web, admins turn sharing on with **Share AI reply reports with Ingenio** on the Platform page, after reading what leaves, and see who turned it on, when, and how many reports wait or couldn't be sent; the Cloud connection card shows the reports that couldn't be sent. While sharing is on, each thumbs-down on a socio's reply asks first: a reason, an optional note and what goes to Ingenio, including the line when the message it answered is someone else's; Cancel gives no thumbs-down. A sent report shows **Shared with Ingenio**, and removing its thumbs-down warns that it doesn't recall the report. The mobile app's confirmation comes next; there a thumbs-down stays plain until then. It needs a cloud connection that grants `reports:write`. See AI reply reports in docs/SETUP.md and SECURITY.md.
- **Socio Mobile tells you when it needs an update (CB-553).** Each server now says which app versions it works with at `GET /api/client/compat`, and answers an app below its minimum with one clear refusal (`426 client_update_required`) instead of whatever breaks first. The app then shows Update Socio for that workspace, with TestFlight on iOS, Check again and your other workspaces; nothing on the phone is signed out or erased, and what you wrote sends once you update. A newer recommended version shows a banner you can dismiss. The web, MCP and agents are never refused for a version. Today's minimum is 0.2.7; operators can override it with `APP_MINIMUM_VERSION` and `APP_RECOMMENDED_VERSION` (docs/SETUP.md).

### Fixed

- The Add a device page on link.socio.sh now says to open the link from your camera or a message, or to update Socio (or reinstall it) and scan the code again, instead of pointing to an in-app scanner that doesn't exist yet (CB-565).
- Once a phone claims the code, the web's **Add a device** dialog says which device is asking to sign in and shows the time left to confirm. Typing or pasting the 6-digit code (spaces and dashes are fine) sends it at once, with no **Sign in** button, and the dialog no longer shows the scan instructions or "No app yet?" (CB-567).

## v0.55.0 (2026-11-26)

A Space's library now opens at its top level, so you open a page to see the pages inside it, with All pages still one click away. Deployments can also enroll with Socio's cloud services; nothing uses the connection yet.

- Browse a Space's pages by level (CB-426)
- A deployment can enroll with Socio's cloud services (CB-559)
- Closing an issue report you have edited asks first (CB-495)
- Search in a Space's library says it's sorted by relevance (CB-497)

### New

- **Browse a Space's pages by level (CB-426).** The library opens at a Space's top level instead of listing every page at once. A page with pages inside shows how many, and opening it shows what's inside, with a trail back up and **Open page** for the page itself. **New page** creates the page inside the level you're in. **All pages**, in the new **Browse pages** menu, keeps the full list with each page's path, and search still covers the whole Space and now shows each result's path.
- **A deployment can enroll with Socio's cloud services (CB-559).** With a provisioning token in `SOCIO_CLOUD_ENROLLMENT_TOKEN_FILE`, the server makes its own Ed25519 key, registers the public half with the issuer and keeps the private half sealed under the data key. It then gets short-lived access tokens with signed requests, and syncs once a day: its version, origin and a fingerprint, nothing else. A deployment that sets none of the new settings runs exactly as before and sends nothing. Nothing uses the connection yet; the push relay and reply reports come next. See Cloud connection in docs/SETUP.md.

### Fixed

- **A long socio name stays on one line in the sidebar (CB-430).** A long name next to the Personal badge wrapped out of its row into the rows below; it now ends in an ellipsis instead.
- **The Space library says "Sorted by relevance" while you search (CB-497).** Search results come in order of relevance, but the sort menu still showed "Recently edited" or "Name A–Z". During a search the menu now gives way to "Sorted by relevance", and clearing the search brings back the sort you chose.
- **Closing an issue report you have edited asks first (CB-495).** Escape, the close button, Cancel or a click outside the report threw away what you had typed and attached. If you changed anything, Socio now asks whether to discard the draft; Keep editing returns you to the field you were in. A report you haven't touched still closes right away.

## v0.54.0 (2026-11-26)

Saving a page keeps everything you didn't edit exactly as it was, and socios no longer fail a tool call over a number or a yes or no sent as text. Socio Mobile testers need the latest build.

- Saving a page keeps the parts you didn't edit exactly as they were
- Socios no longer fail a tool call over a number or a yes or no sent as text
- Socio Mobile 0.2.6 and older need 0.2.7
- Dependencies move to patched versions

### Breaking

- **Socio Mobile 0.2.6 and older need 0.2.7 (build 3806): TestFlight on iOS, Socio Preview 3806 on Android.** The server no longer keeps answering in the shapes the app had before AG-UI 1.0: attachments come only as AG-UI 1.0 media parts, a transcript message's `author` and `at` only in its `metadata`, and the `X-Socio-Reads` header is gone. An installed build of 0.2.6 or older shows no attachments, loses some run details (a message's author and time), may send a delivered message again after a lost answer, and can't send an attachment (the server refuses the old reference and says to update). Testers update to 0.2.7: from TestFlight on iOS, and Socio Preview on Android. Conversations stored before AG-UI 1.0 still read in full, their old attachment references included.

### Changed

- **A tool input with a number or a boolean sent as text runs instead of failing.** When a socio's call to a server tool fails the tool's schema only because a number came as text (`"timeoutMs": "18000"`) or a boolean as `"true"` or `"false"`, Socio reads it as the number or boolean and runs the tool, so the model no longer spends a round on the retry; the `Model tool call … repaired input` log line names each field. Nothing else is repaired: `null`, an empty or other text, a missing field, and a field whose schema also takes text or an object stay as they were, and the model gets the schema error as before. A whole number field takes plain digits only (`"1e3"` and `"1.5"` stay text). The library's own repair stays off. Each schema failure, repaired or not, is a new `tool_input` entry in the turn's trace: the tool, each issue's path, code and expected and received types, and the repair, never a text value.
- **AG-UI 1.0 and CopilotKit 1.90.** Socio moves to `@ag-ui/client` and `@ag-ui/core` 1.0.5 and `@copilotkit/*` 1.90; Telegram stays on `@copilotkit/channels-*` 0.11.1, the last release that has it. Attachments are now written as AG-UI 1.0 media parts (`image`, `audio`, `video` or `document`, by the file's type) whose `source` is `{ type: 'file', value: <attachment id>, provider: 'socio' }`, with the file name in the part's `metadata`, from the web app, Socio Mobile, the steering queue and Telegram. The old `{ type: 'binary', id, mimeType, filename }` reference is still read in stored conversations, and every client gets it as the new part. A transcript message's `author` and `at` come in its `metadata`, which AG-UI 1.0 keeps. Runs stored before the upgrade replay as before: their reasoning events (`THINKING_*`, now `REASONING_*`) and their attachments come through. Changing dependencies now goes through `pnpm deps` (docs/TOOLING.md).
- **Saving a page keeps untouched blocks byte-identical.** Editing a page in the web editor or in Socio Mobile no longer rewrites the whole document on save: every block you didn't touch keeps its exact Markdown, spacing and markers included, and only the blocks you changed are written again. A page that can't be matched block by block saves as it did before.
- **Dependencies move to patched versions.** The security pass clears 60 of the 69 open dependency alerts (Hono, the MCP SDK, nodemailer, Zod, Vite and others, plus scoped overrides). Effect moves to 4.1, Vitest to 5.1, jsdom to 31, TanStack AI to 1.8, SimpleWebAuthn to 14, web-push to 4 and `@noble/curves` and `@noble/hashes` to 2.4. Passkeys, Web Push and DPoP proofs work as before; nothing changes in how Socio works.

### Upgrading

- **Images come from `ghcr.io/erden-sh`.** From this release, Socio's images are published as `ghcr.io/erden-sh/company-brain:vX.Y.Z@sha256:<index-digest>`, and the same for `company-brain-apps`, `company-brain-coding-git`, `socio-coding` and `company-brain-supervisor`. Point every image reference at the new owner and pin the new index digests. No migration or setting changes.

## v0.53.1 (2026-11-24)

A maintenance release: the docs and examples use generic names, and nothing changes in how Socio works.

- Docs and examples use generic names

### Changed

- The docs and the examples in them use generic names only, such as an `events` or `dashboards` plugin and hosts under `example.org`. Nothing changes in how Socio works, and no setting, migration or image change is needed.

## v0.53.0 (2026-11-23)

A plugin's Update now asks an admin to approve anything the new version adds, and the old `openAnyHttps` acknowledgment no longer updates a plugin. Admins can make data API tokens for scripts, socios can upload images and PDFs into a Space and set an item's status, plugins get release notes with a What's new dialog shown once per person, and nothing acts for a deactivated person.

- A plugin's Update asks an admin to approve what the new version adds (CB-531)
- Data API tokens for admins' scripts
- Plugins' release notes, and a What's new dialog shown once (CB-527)
- Socios upload images and PDFs into a Space (CB-524)
- Nothing acts for a deactivated person (CB-528)

### Breaking

- **A plugin's Update asks before it adds anything (CB-531).** Update used to adopt whatever the catalog's new manifest added, asking only about `bridge.openAnyHttps`: a new host the service may reach was applied at the next provision with no prompt, and new permissions, secrets, datasets, write access, webhooks and resource requests weren't shown. Now **Update** opens a review listing what the new version adds, in plain words ("Can now reach api.example.com", "Asks for a new optional secret RESEND_API_KEY"), and the settings whose stored values it deletes. The server adopts an update that adds anything only with an acknowledgment of exactly that diff, bound to the installed and the new manifest's revisions; without one, or with a stale one, `POST /api/plugins/:id/update` answers 409 with the review, and an update committed meanwhile on another runtime is refused the same way. Removals and a new image or version alone need no acknowledgment. The workspace audit's `update` line lists what was acknowledged. `GET /api/plugins` gives each installed plugin's `update` review; the shapes and the diff are in `@socio/shared/plugins/plugin-update`, for Socio Mobile. The old `{ "acknowledged": ["bridge.openAnyHttps"] }` still installs, but no longer updates. See docs/PLUGINS.md, Install, enable, disable, uninstall.

### New

- **Data API tokens for admins' scripts.** A workspace admin makes a data API token in **Settings → Data API**: a name, the scopes `data:read`, `data:write` and `data:admin`, an expiry (7 days unless chosen, 30 at most) and its own budget of data operations a minute (600 unless set, up to 100,000). It is shown once and kept as a hash; admins list and revoke tokens there (`/api/data/api-tokens`). A script, such as a Notion import, sends it as a bearer token to the data API: `data:admin` creates company datasets (owned by the workspace, counted against no person's quota, in backups like every dataset), declares tables, saves field settings and places datasets in a Space its maker edits; `data:write` writes rows; `data:read` reads. It reaches only the workspace's own datasets that no plugin is bound to, never a person's, a socio's or a plugin's, and never deletes, files, exports or grants. Its writes are recorded as `token:<id>`, attributed to its maker; the workspace audit has each token's making, a summary of its use and its revoke. A token stops at once when revoked, when it expires, or when its maker stops being an active admin. See docs/SETUP.md, Data API tokens.
- Socios can change an item's status on the Improvements board when the person asks, with `set_improvement_status`: one item at a time, only as far as the person's own role allows, recorded in the item's status history with the socio and the person. Setting the status it already has changes nothing. Connected agents' `update_issue` says the same (CB-520)
- **Plugins' release notes, and a What's new dialog (CB-527).** A plugin's catalog manifest may carry `releaseNotes`: up to 20 versions, newest first, each with a day, an optional title and Markdown notes (8 KB each, 64 KB in all). The workspace reads them at install and update and keeps the last 50 versions per plugin. What's new and Release notes show a card per plugin the person may open: the versions since they last looked, then the older ones folded away. The first time someone opens the app after Socio or one of those plugins moved to a newer version, a What's new dialog sums it up; closing it is saved for them on the server, so it shows once, on every device. Notes are rendered without raw HTML or images. For Socio Mobile, `GET /api/v1/release-notes/plugins`, `GET /api/v1/whats-new` and `POST /api/v1/whats-new/seen`, with their shapes in `@socio/shared/updates/whats-new`. See docs/PLUGINS.md, Release notes.
- **Socios upload import assets into a Space (CB-524).** `space_media_upload` copies images and PDFs a socio may read (its own folder, granted folders, files attached in the chat) into a Space's media and returns their real URLs and the Markdown to put in the page. Space readers open them, and only they: removing someone from the Space stops their access at once. The person must edit the Space and approve sharing new content (capability `media.space_upload`, under their usual policy). Content is checked by its bytes (PNG, JPEG, GIF, WebP up to 5 MB, PDFs up to 25 MB, 20 files a call), retries reuse the same asset, and each file reports its own success or failure. Uploads no page names are cleaned up after 7 days; deleting a page never removes one another page still names, and moving a page moves links to its PDFs too. Repairing an existing import's assets is a separate follow-up.

### Fixed

- Nothing acts any more for a deactivated person (CB-528). A socio's turn for them is refused before any tool runs, whatever started it (a chat, Telegram, a scheduled task, a goal, a work cycle or an approval's continuation), and a turn already running stops at its next tool call, saying the person is deactivated. Board writes (`file_improvement`, `vote_improvement`, `comment_on_improvement`, `edit_improvement`, `set_improvement_status`) refuse a deactivated person, an admin's too. Their pending approvals can't be decided or carried out, and their socios' computer and job data tokens open nothing from the next request, even when the deactivation came from the command line.

### Upgrading

- **Plugins' release notes (CB-527).** The plugins' migration 5 (expand only) adds the `plugin_release_notes`, `plugin_release_state` and `plugin_release_seen` tables. The release before runs on it; no setting to apply.
- **Data API tokens.** The data space's migration 17 (expand only) adds the `data_api_tokens` table and `byUserId` to `data_audit`. The release before runs on it; no setting to apply.
- **Space media uploads (CB-524).** The media migration 7 (expand only) adds five nullable columns and two indexes to `media_embeds`; it is instant, and the release before runs on it. No setting changes.

## v0.52.0 (2026-11-23)

Operators become admins and each workspace gets an owner; admins now decide early access for the whole workspace, personal opt-ins are removed, and features in development stay off unless the deployment is marked internal. Plugins with their own storage are now backed up with the workspace, and an idle HTTP/2 connection no longer restarts the server.

- One admin tier, and each workspace has an owner (CB-390)
- Admins decide early access for everyone; personal opt-ins are removed (CB-503)
- Features in development are off unless the deployment is internal (CB-503)
- Plugins with their own storage are backed up with the workspace (CB-458)
- An idle connection closing no longer restarts the server (CB-516)

### Breaking

- **One admin tier: the operator role is retired (CB-390).** Socio has two roles, admin and member. Every operator is an admin from the upgrade on, with one workspace audit line each, and nobody shows as "Operator" anywhere. Admins now remove people permanently, manage every account (other admins' included), change sign-in under Settings → Access (in person, with a step-up), edit branding, and see everyone's data space use and the workspace's schedule counts. The last-admin rule is the only one left: an admin may leave or be demoted as long as another active admin remains. `pnpm run auth create-user --role operator` is refused with a message naming the change, and `bundle import --as` must name an active admin. An older app or script that sends `operator` as a role gets 400 "Unknown role".
- **No more personal opt-in for early access; feature pages move to the workspace's settings (CB-503).** Admins now decide every switchable feature for the workspace, for everyone or for some roles and people, on two pages in the Workspace group: **Optional features** (released features that stay switchable) and **Early access** (experimental ones). Account → Early access is gone, and no route takes a person's own choice any more. People who had opted into an early-access feature lose it on upgrade, unless an admin's rule covers them: check Settings → Early access and add the people or roles who should keep it. The pages show what this server's configuration decides (`FEATURE_FLAGS`, a stored server rule, the plan) read-only, keep owner, removal date and tools under Details, search long lists, and offer no server-level controls. What's new links admins to Early access.
- **Features in development are for internal deployments only (CB-503).** A `dev` flag is never listed nor on in a customer deployment, whatever `FEATURE_FLAGS`, a stored rule or a plan says; its routes answer 404 and its socio tools stay off. On a customer deployment, `dev` flags switched on through `FEATURE_FLAGS` turn off on upgrade, unless the deployment is marked internal or the flag is promoted to early access; the start log names the entries it ignores. On an internal deployment admins switch them on Settings → In development.

### New

- **The workspace owner (CB-390).** Each workspace has one owner: an admin other admins can't demote, deactivate or remove, sign out or make a password link for, and whose way to sign in they can't take away under Settings → Access. People marks the owner; the owner hands ownership to another active admin with **Make owner** (their name typed and a step-up), stays an admin, and every admin is told. The owner can't demote or deactivate themselves, or leave, until then. Only the server's shell can deactivate the owner; ownership then passes to the earliest-created active admin.
- **Run a dataset query spec (CB-451).** `POST /api/data/specs/run` checks a query spec as validate does, then runs it as one parameterized SQLite query through the person's own read access, with the data space's read-only checks, time limit and row and byte caps, and answers typed columns and rows, totals the database computed, partial periods, the window and the rows it read. Running totals carry their opening balance into the first month shown, and comparison windows with a bucket give "this year vs last year, by month". A view computed on the server keeps the same rows in the same order as the offline evaluator does; that evaluator now reads numbers stored as text and stored dates and times strictly, as the server does.
- **Field settings for dataset columns (CB-451).** Each column of a dataset table can keep a kind (such as select, currency or person), a label and its settings: `GET /api/data/datasets/:id/tables/:table/fields` gives every field to anyone who can read the dataset, and `PUT …/fields/:field` saves one for people who may write it (its owner, or an admin for workspace and plugin datasets), refusing a kind the column's type doesn't take, a stale version (409 `field_conflict`) and, until confirmed, removing options that rows still use (409 `options_in_use`). Every save and refusal is audited. The query spec validator reads the stored settings, and a plugin manifest may declare a column's `field`, applied at install and update when the column has none and never over a person's choice. With `datasets-in-spaces` on, editors get a **Fields** panel on the dataset's page. The shared view contract gains the writes, pickers and exports the native apps need.
- **Row stamps and a changes read for offline copies (CB-451, CB-469).** Every dataset row with a primary key now carries the stamp of the write that last changed it, from a per-file sequence that never goes back (history prunes don't touch it), with a generation that each restore of a backup replaces, and deleted rows leave a tombstone kept for **Remember deleted rows for** in **Settings → General → Data space** (`DATA_STAMP_TOMBSTONE_DAYS`, 30 days). `GET /api/data/datasets/:id/tables/:table/changes?since=<token>` answers the rows changed and the keys deleted since a token, or `reconcile` after a restore. Datasets get stamps on their next write. See docs/SETUP.md, Row stamps and changes.
- **The app SDK backs up a plugin's volumes, with a conformance kit (CB-458).** For a service plugin's own image: `socio.backup.serve({ volumes, schemaVersion })` answers the workspace's snapshot protocol on `/__cb/backup/*`, for the workspace's host envelope only. By default it walks each volume, copies each SQLite database through SQLite's online backup API into a standalone copy (no `-wal`, `-shm` or `-journal` file goes with it, and its journal mode is set back on restore), takes other files as they are, and skips symlinks, an `exclude` list, and `*.key`, `*.pem` and `.env` unless listed; a plugin with its own format passes `begin`, `openItem` and `end` instead. While the workspace holds writes for a snapshot, writing requests answer 503 with `Retry-After` until the hold's 10-minute lease or its own end. In restore mode (`CB_RESTORE_SNAPSHOT`) it serves only health and the restore routes, checks every pushed chunk and item against the manifest, and on commit exits with status 0 so the task starts again on the restored data; after a restore, `socio.backup.restored.held` stays true until an admin releases the hold on outward work (`CB_RESTORE_HOLD`, `onRelease`). `socio.backup.request({ reason })` asks for a snapshot. `@socio/app-sdk/backup-check` checks any plugin, in any language, against the protocol in its own CI. The workspace's backups call it (below). See packages/app-sdk/README.md, Backups.
- **Plugins with their own storage are backed up with the workspace (CB-458).** Every scheduled backup now takes a snapshot of each enabled service plugin whose manifest declares `service.backup`, one at a time, after the database and the data spaces: only the chunks that changed are fetched, each is sealed on the backup volume under the data key and checked again after the snapshot, and the off-site copy (the app's and `pnpm run backup`'s) sends them under the run and once per chunk. A plugin that hangs, fails, lies about a hash, runs short of space or goes over its size cap fails alone, with a reason that names no path; the workspace's own backup, its off-site copy and workspace upgrades go on. Such a plugin stops showing **Not backed up** once it has a good snapshot. Its page gets a **Backups** card with its status, **Back up now** (admins, audited) and the snapshots kept; Service setup and the Plugins page show a plugin whose backup is failing or out of date, and admins get a notice on the first failure, when it goes out of date (at most daily while it lasts) and when it recovers. A plugin may ask for one itself with `socio.backup.request({ reason })`: at most one an hour and four a day. One plugin's snapshot holds at most 20 GiB by default (`PLUGIN_BACKUP_MAX_GB`), which an admin raises in **Settings → General → Plugin backups**. A plugin's newest good snapshot is kept past `BACKUP_KEEP` until a newer one succeeds. Plugin snapshots need `DATA_ENCRYPTION_KEY`. See docs/PLUGINS.md, Volumes and backups.

### Changed

- Datasets in Spaces is now in early access: workspace admins can turn it on in Settings → Early access (CB-451).

### Fixed

- **An idle HTTP/2 connection closing no longer stops the server (CB-516).** Node's `fetch` can report "socket idle timeout" with no handler when a pooled HTTP/2 connection it no longer uses times out, and the server exited with code 1 and was replaced. That notice is now logged as one `Recovered:` line and the server keeps serving; any other error that reaches the top still logs its `Fatal:` line and exits with code 1.

### Upgrading

- **Mark internal deployments (CB-503).** Set `SOCIO_DEPLOYMENT_KIND=internal` on each deployment the team that builds Socio uses to try features in development; leave it unset on customer deployments (the default). See docs/SETUP.md, Feature flags.
- **Flags migration 2 retires personal opt-in (CB-503).** It sets `optIn` to 0 on every stored flag rule and deletes every row of `flag_choices` (each choice stays in `workspace_audit`); triggers keep them that way while the previous release still runs during a start-first deploy, so no stored choice takes effect in either release. The column and table are dropped by a later contract migration.
- **The operator role's data migration (CB-390).** Auth migration 16 adds the `auth_workspace_owner` table and records the workspace owner: the earliest-created active admin or former operator that isn't a service account (one audit line), and writes one audit line per former operator. Stored `operator` values stay as they are for now: the previous release keeps running on the database during a start-first deploy and still guards those accounts, so this release reads each as `admin` and a later release's contract migration rewrites them. Each boot adds `admin` to feature-flag rules aimed at `operator`, so they keep reaching the former operators.
- **`AUTH_FIRST_ADMIN_EMAIL` and `AUTH_FIRST_ADMIN_LINK` replace `AUTH_OPERATOR_EMAIL` and `AUTH_OPERATOR_LINK`.** The old names are read for two more releases, with a startup warning; the new ones win when both are set. The first admin is made only while the workspace has no active admin, and is its owner. Rename them in each deployment's environment.
- **Field settings (CB-451).** The data space's migration 16 (expand only) adds the `data_field_settings` table; the release before runs on it.

## v0.51.0 (2026-11-22)

Spaces can now hold datasets beside their pages, with a Private group for your own, socios ask for your consent on an approval card instead of in a reply, plugin backups get the sealed store they go into, and plugin authors can test against the real data API.

- Datasets in Spaces, and a Private group, behind the `datasets-in-spaces` flag (CB-451)
- Approvals for actions always show as a card in the chat (CB-492)
- A sealed, per-plugin snapshot store on the backup volume (CB-458)
- A data API test harness for plugins (CB-476)

### New

- **Datasets in Spaces, and a Private group (CB-451).** A dataset shared with a Space is now one of the Space's items, at its root or under one of its pages, beside the pages. `GET /api/spaces/:spaceId/items` lists a Space's pages and datasets in tree order (404 for a Space you can't read), and `GET /api/data/private-items` lists your own datasets that are in no Space, socio scratch datasets included. Each item has a `version` that changes whenever any field it lists changes (title, place, owner, tables and row counts, the socio and plugin badges); compare it for equality only. Placing a dataset in a Space, or moving it within or between Spaces, takes the Space's editor role (or a workspace admin) and managing the dataset; taking it out takes only managing it. When a page is deleted, its datasets move up to its parent. In the web app, behind the `datasets-in-spaces` flag: the sidebar shows datasets in their Spaces, a **Private** group sits at the top of Spaces, a Space's **Dataset** menu (**New dataset**, **Add existing dataset**) is shown to its editors, and a dataset's page can put it **Under page**. Item kinds from a newer release show as "Not supported in this version".
- **A data API test harness for plugins (CB-476).** A service plugin's tests can run against Socio's own data API (the query rules, write guard, limits, batch `expectChanges`, `RETURNING`, read batches and the plugin budget) over a temporary database: in process with `startDataHarness`, or as a process from the app's release image with `node dist/server/data-harness/main.js`, which serves only `/api/data/*` and the data token exchange. `harnessData(origin)` in `@socio/app-sdk/check` points `fakeSocio` at it. See docs/DATA-TEST-HARNESS.md.
- **The dataset view contract (CB-451).** `packages/shared/src/dataset-views/` holds the view definition, answer and sync types that the server, the web app and the phone app share, with fallbacks for parts from a newer release, a row evaluator and formatter, and reference fixtures. Nothing serves views yet.
- **A sealed, per-plugin snapshot store on the backup volume (CB-458).** `BACKUP_DIR/plugins/<id>/` keeps each plugin's snapshots as content-addressed chunks (SHA-256, 4 MiB each for databases and anything over 64 MiB), each stored once and sealed under the data key on the local disk too, with a sealed record per snapshot. The workspace checks a plugin's manifest before fetching anything (20 GiB per snapshot by default, which an admin will be able to raise per plugin; 200,000 items; a 16 MiB manifest; no `..`, absolute or control-character paths, unknown volumes, duplicates or SQLite `-wal`/`-shm`/`-journal` files beside a database), refuses a chunk whose size or hash doesn't match, and checks free space first. Retention keeps run snapshots with their run, three of each other kind and uninstall snapshots for `PURGE_BACKUP_DAYS`, then sweeps chunks nothing lists; a check re-reads every chunk and runs SQLite's integrity check on each database in a worker. Nothing takes plugin snapshots yet: the scheduled run does in a later step.

### Upgrading

- **Datasets in Spaces (CB-451).** The data space's migration 15 (expand only) adds `spaceParentId`, `spacePosition` and `spaceAddedAt` to `data_datasets`, with an index; datasets already shared with a Space stay at its root, in the order they were last changed. The release before runs on it.

### Fixed

- A large linked-page import asks on an approval card ("Import up to 20 linked pages from …") and runs once you approve it, or reports that nothing was done once you deny it, instead of asking you to type your approval. Socios are told never to ask for approval in a reply; one that does is logged, and the socio's next turn is told to use the card (CB-492)

## v0.50.0 (2026-11-21)

Plugins now say whether their own storage is backed up, get their own data budget, read batches and RETURNING rows, and can open any https link after you confirm it.

- Plugins say whether their own storage is backed up (CB-458)
- A plugin's data token has its own budget (CB-473)
- Read batches, and batch assertions with RETURNING (CB-475)
- Embedded plugins can open any https link, after you confirm it

### New

- **The workspace can call a plugin as itself, on one task (CB-458).** Socio's server signs a host envelope (`x-cb-actor` with `acc: "host"`) for its own calls to a service plugin on the reserved `/__cb/` prefix, and the app SDK takes it there and nowhere else: a person's or a socio's envelope on `/__cb/` gets 401, and a host envelope opens no other route. A host call can name one running task (`x-cb-runtime-task`); the runtime ingress sends it to that task only, or answers 502, so every request of one snapshot reaches the same replica. Nothing calls it yet: the backup steps that follow do. See packages/app-sdk/README.md.
- **Plugins say whether their own storage is backed up (CB-458).** A service plugin's manifest can now mark a volume `ephemeral: true` (a cache) and declare `service.backup: { protocol: 1, schema: <n> }`, which every other volume needs. The workspace doesn't take plugin snapshots yet: every installed plugin with such a volume shows **Not backed up** on the Plugins page and its own page, and Service setup lists it under **Plugin data**. One whose installed version declares no `backup` keeps running, in red, and admins get a notice when it is flagged and a weekly reminder until an **Update** adopts a catalog entry that declares it. The catalog warns before install, and at load, about an entry with a volume and no `backup` ("this release is the last that installs it": the next minor release refuses it) and about any entry that keeps data in private storage instead of workspace datasets. See docs/PLUGINS.md, Manifest.
- **A plugin's data token has its own budget (CB-473).** Plugins no longer share socios' 120 data operations a minute: each plugin's token gets 600 (`DATA_PLUGIN_STATEMENTS_PER_MINUTE`), which an admin changes for all plugins in **Settings → General → Plugin datasets** and for one plugin on its page, under **Datasets**. Socios' and people's limit doesn't change. See docs/PLUGINS.md, Datasets.
- **Read batches (CB-474).** `POST /api/data/datasets/:id/read-batch` runs up to 32 SELECTs read from one snapshot and counted as one operation, each with the query's checks, time limit and caps.
- **Batch assertions and RETURNING (CB-475).** A batch statement may say how many rows it must change (`expectChanges`): any other count rolls the whole batch back with a `409` naming the statement. The batch now answers each statement's changes, last row id and `RETURNING` rows, which is what a D1-style driver needs.
- **Check a dataset query before it runs (CB-451).** `POST /api/data/specs/validate` checks a dataset query spec (source, filters, sorts, groups, measures, time windows, segments and totals) against the dataset's live table, through the person's own read access, and answers every problem at once with its JSON path. Nothing runs queries from a spec yet: the dashboards that follow build on it.
- **Standard Webhooks in the app SDK (CB-479).** `@socio/app-sdk/webhooks` signs and verifies Standard Webhooks v1 (`verify`, `sign`, `generateSecret`, `parseSecrets`) and wraps a fetch-style `receiver` that refuses a bad signature and answers a repeated `webhook-id` once. It has no dependencies and no Node APIs, so it runs in plugins, workers and adapters. See packages/app-sdk/README.md, "Standard Webhooks".
- **Embedded plugins can open any https link, after you confirm it.** A plugin whose manifest declares `bridge.openAnyHttps: true` may ask the workspace to open a website, a stored file or a PDF in a new tab; the workspace asks first ("Open docs.example.com in a new tab?", **Open** / **Cancel**) in its own dialog, which the plugin can't draw or press. Links the plugin lists in `bridge.open` still open without asking; only `https:` links ever open. The declaration is a sensitive scope: the install page, the plugin's own page and an update that adds it show it with a "Sensitive scope" warning, and that update asks for a review first. Plugins without it work as before. See docs/PLUGINS.md, Manifest.

### Changed

- **A query's byte cap counts UTF-8 bytes (CB-474).** `DATA_QUERY_MAX_BYTES` and a plugin dataset's query byte cap used to count characters, so text outside ASCII could return up to three times the cap. Queries, read batches and `RETURNING` rows now count the bytes the answer carries, so such a query may be truncated sooner.

### Upgrading

- **Plugin data budgets (CB-473).** The data space's migration 14 (expand only) adds `data_plugin_budgets`, where an admin's budget for one plugin is kept. A plugin that made more than 120 data operations a minute before now gets 600.

### Fixed

- **The apps proxy no longer forwards a person's request on `/__cb/…` to a service plugin (CB-458).** Only `/__cb/auth` is the proxy's on a plugin's origin; any other path under `/__cb/`, and spellings a router could decode or fold to it (`/__CB/`, `%5F%5Fcb`), now answer 404 over HTTP and WebSockets, for people and socios alike, instead of reaching the plugin.
- **A RETURNING subquery in a batch reads only the dataset's own tables (CB-475).** SQLite names a table read inside a `RETURNING` subquery without its database, which the batch's guard took for a CTE: a statement's `RETURNING` could read the engine's own tables (row history, `_writes`), at most as an error that told one bit, since the rows weren't returned. Those reads are now checked as every other read is, and refused.

## v0.49.0 (2026-11-21)

Plugin datasets now belong to the workspace, so one plugin can read what another writes, and a plugin can no longer reach another plugin's volumes.

- Plugin datasets belong to the workspace (CB-451)
- A reinstalled plugin asks before it takes its old datasets back (CB-451)
- CSV exports can't carry spreadsheet formulas (CB-451)
- A plugin can no longer mount another plugin's volumes

### Breaking

- **A reinstalled plugin no longer takes its old datasets back by itself (CB-451).** The install screen offers them, preselected; an install through the API without `bindings` gets new, empty datasets. And a dataset a plugin writes is that plugin's alone: writes to it by people, socios, apps and admins (rows, tables, indexes, batches) are refused with "Written by <plugin>". Reading it through grants and Space sharing is unchanged.

### New

- **Plugin datasets belong to the workspace (CB-451).** A service plugin's manifest now declares the datasets it needs, each with `read` or `write` access and the columns it expects. At install, an admin binds each need to a new or an existing workspace dataset; a read need may stay unbound (**Not now**). Each dataset has one writer. Columns are checked when binding, and a writer's update that would break a plugin reading its dataset is refused, naming that plugin. Uninstalling unbinds and keeps the data, shown on the Data page as "Was written by <plugin>". A plugin's data token covers every dataset bound to it with its access, so a dashboards plugin can read what an events plugin writes on its own schedule, with no person present. The plugin's page has a **Datasets** section to see and change the bindings. A manifest entry without `access` works as before: a new dataset, bound at install with no question. See docs/PLUGINS.md, Datasets.

### Upgrading

- **Plugin datasets move to the workspace, with no gap during the deploy (CB-451).** The data space's migration 13 (expand only) adds `data_plugin_bindings`. At start, each live `plugin:<id>` dataset its plugin declares is bound to it under the same name, keeping its owner and file, so a runtime of the previous release still finds it during a start-first deploy, and datasets made meanwhile keep the plugin's owner too. Once no previous-release runtime runs (the `workspace-datasets` runtime contract), they move to the reserved owner `ws:workspace`, keeping their ids, grants, Space shares, retention, history and audit; their files move from the plugin's directory to the workspace's under `USER_DATA_DIR`. The hourly run repeats the step. Datasets of plugins no longer installed become unbound workspace datasets. Take the usual pre-upgrade backup.

### Fixed

- **A plugin can no longer mount another plugin's volumes.** The Docker socket proxy checked a plugin's volume names by prefix, so plugin `foo` could mount `socio-plugin-foo-bar-data`, plugin `foo-bar`'s `data` volume. It now takes only an exact `<prefix>-<id>-<volume>` name that no other service mounts and that no installed plugin whose id extends this one's (`foo-bar` for `foo`) has in its own namespace. It checks and applies service creates, updates and volume deletes one at a time, and it deletes a volume only when no service mounts it. A plugin network is deleted only when its labels, if it has any, name that plugin. Volume names do not change.
- **CSV exports can't carry spreadsheet formulas (CB-451).** A text cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return is now written with a leading `'`, so a spreadsheet shows it as text instead of running it. Numbers stay numbers. BLOBs are base64 and get the same apostrophe when their base64 starts with `+`; strip it before decoding. Every CSV export goes through one helper, `csvField` in `packages/shared/src/text/csv.ts`; today that is the Data page's table export.

## v0.48.0 (2026-11-19)

Board items can now say which plugins and apps they are about, and a plugin's own pages get addresses you can reload and share.

- Tag issues with the plugins and apps they're about (CB-442)
- Admins see every app's name and owner (CB-442)
- Plugin pages you can link to, and plugin downloads (CB-446)

### New

- **Tag issues with the plugins and apps they're about (CB-442).** An item on the Improvements board can name the plugins and apps it is about, or **All plugins** or **All apps**, under **Components**: chosen when reporting (a plugin's page, its settings and an app's **Report issue** start with it chosen), changed afterwards by admins only, shown as chips on cards and filtered with the board's **Component** filter (an exact match). Everyone sees only the plugins they may use and the apps they may open; a tag they can't see is left out everywhere, and an admin's edit keeps the tags it can't see. A tag keeps the name it had, so an uninstalled plugin or a deleted app still reads, and a new app at a deleted app's address is a different app. Automatic triage suggests components too: admins see every suggestion, others only those they may see, and its comment never names them. Connected agents get `components` on `file_issue`, `update_issue`, `read_issue` and `list_issues` (`component` filter), and `list_issue_components`; socios' `file_improvement` sets the plugin or app the conversation works in when the person can see it. API: `GET /api/issues/components`, `components` on `POST` and `PATCH /api/issues…`, `GET /api/issues?component=`, and a `components` label map on the list and the detail. Help: [The Improvements board](/docs/improvements).
- **Admins see every app's name and owner (CB-442).** The Apps page lists, for admins, the apps they can't open under **Other apps in the workspace**, by name and owner only (`others` on `GET /api/apps`). Opening an app still takes being its owner or reading the Space it is shared with.
- **Plugin deep links (CB-446).** An embedded plugin whose manifest sets `bridge.routes` gets workspace addresses for its own pages, `/plugins/<id>/<path>?<query>#<fragment>`, mirroring the app's route exactly, so a page survives a reload and can be shared. `@socio/plugin-ui`'s bridge reports the route by itself and follows the workspace when a link or Back moves it; the frame never reloads. A plugin's settings page moved to `/settings/plugins/<id>`, and a tab plugin opens from `/plugins/<id>`; the old `/manage` and `/open` addresses still lead there. The sidebar keeps the plugin highlighted on its deep links. Embedded plugins may also start downloads (the frame's sandbox adds `allow-downloads`), such as the Events plugin's CSV export.

### Upgrading

- One expand-only migration (`issues` 16): a new `issue_components` table, and a `components` column on `issue_triage`. The release before runs on it.

## v0.47.0 (2026-11-19)

A plugin can now reach a host an admin types into its settings, such as the Cloudflare Worker behind the Forms plugin.

- Plugin egress from a URL setting (CB-441)

### New

- A plugin manifest's `egress` may list `{ "fromConfig": "<FIELD>" }`, where FIELD is a declared `url` setting: at every provision Socio adds that setting's https host (its installed value, else its default) to the plugin's signed egress allow list, adds nothing for an empty or unusable value, and shows the allowed hosts, and why a setting added none, under **Outbound network** on the plugin's page; a settings change provisions the service again so the host follows it (CB-441)

## v0.46.4 (2026-11-18)

A room's history now says whom each person's message mentions, so the phone can show the same "@you" badge as the web.

- A room's history marks the messages that mention you (CB-416)

### Changed

- A room's history, on a cold load and on pages before or after a cursor, gives each person's message that mentions people its `mentions` (each one's name and whether it is you), as the room's transcript gives the web, so the phone shows "@you" without reading the transcript; a message that mentions nobody, and any message outside a room, has none (CB-416)

## v0.46.3 (2026-11-18)

A chat deleted in one tab no longer flashes an error in another tab that had it open, and the phone says why a failed turn wasn't answered from the chat's history alone.

- A tab showing a chat that another tab deletes goes straight to "Conversation not found." without an error toast
- A chat's history names each failed run's reason, so the phone needs no room transcript to word it

### Changed

- A chat's or room's history, cold pages and pulls after a cursor alike, says why each failed run failed (`failure`, the code the web reads from the transcript), so the phone words "Sebas's message wasn't answered: …" without reading the room's whole transcript (CB-406)

### Fixed

- A tab that had a chat open when another tab deleted it no longer asks for that chat's screen capture once more and shows a "Conversation not found." error toast on top of the page: its capture poll waits from the moment the other tab's note arrives, and a capture that comes back 404 says nothing

## v0.46.2 (2026-11-18)

A plugin page shows its name once: the second bar is gone and Open in a new tab moves into the top bar.

- Plugin pages drop their second header bar; Open in a new tab sits in the top bar, or its … menu on phones

### Changed

- A plugin page that runs in Socio's frame no longer draws a second bar under the header with its name: the header alone shows the name, Open in a new tab is an icon button beside it (in the ⋯ menu on phones), and the plugin gets that room

## v0.46.1 (2026-11-18)

Service plugins follow their image when the operator moves it to another registry.

- An installed plugin follows the catalog to its image's new registry when the digest is the same, without an admin's Update

### Fixed

- An installed service plugin follows the catalog when its image moves to another registry at the same digest, so a runtime that allows or pins only the new location no longer refuses every provision. A plugin whose service has no revision label also gets a new or rotated `PLUGIN_REGISTRY_AUTH` login, once per login, and a failed check against an install now logs the reason (the runtime's refusal, say)

## v0.46.0 (2026-11-17)

Service plugins keep working after an upgrade, and plugin images can come from a private registry.

- Socio joins the apps ingress, the app and the egress proxy to every plugin's network again within a minute of an upgrade dropping them
- Plugin images pull from a private registry with a login an admin saves as the `PLUGIN_REGISTRY_AUTH` secret

### New

- **Plugin images from a private registry.** An admin saves the registry login as the workspace secret `PLUGIN_REGISTRY_AUTH` on **Settings → Secrets** (JSON: `{"registry": "ghcr.io", "username": "…", "password": "…"}`; for GHCR a classic token with only `read:packages`), over the deployment's `PLUGIN_REGISTRY_AUTH(_FILE)`. Socio sends it with every plugin service create and update, only for images on that registry, so Swarm keeps it with the service and every task start pulls with it, on any node. The service carries the login's fingerprint as `socio.registry` (keyed, never the password), and the plugins check provisions again any service whose fingerprint isn't the login in force, so a new or rotated login reaches every plugin within ten minutes. Socio's first read of each version is in the workspace audit as `system:plugins`. A login that isn't that JSON is logged once (never quoted) and plugins pull without it.

### Fixed

- Service plugins no longer go unreachable after a stack update. An upgrade rewrites the apps ingress', the app's and the egress proxy's networks from the stack file, which doesn't know the plugins, so the ingress answered 502 and plugins couldn't reach Socio or the egress proxy until their next provision. Socio now joins those services to every enabled service plugin's network again at start and every minute (`POST /v1/services/:id/networks` on the apps runtime); a service already attached isn't touched. The full plugins check still runs every ten minutes.

### Upgrading

- Optional: set `PLUGIN_REGISTRY_AUTH_FILE` on `app` (the IaC side's render, from the provider) for a deployment whose plugin images are private, or let an admin save the `PLUGIN_REGISTRY_AUTH` secret. The `app` and `apps` images must be the same release: an older apps runtime keeps no `socio.registry` label, so a newer app would provision its plugins on every check.

## v0.45.0 (2026-11-17)

Each installed plugin gets its own admin page, with typed settings that save as you go, undo and redo, and Uninstall in a separate danger zone. Admins can also set how long analytical tables keep their data.

- Each installed plugin has its own admin page, and Uninstall sits in a danger zone that asks for the plugin's name (CB-393)
- Plugin settings use switches, number fields and choices, and are checked as you type (CB-395)
- Plugin settings save as you change them, with undo and redo, and the plugin restarts once when you're done (CB-398)
- Admins set how long each analytical table keeps data, with a preview of what a change would drop (CB-387)

### New

- **Admins control analytical tables' retention (CB-387).** On the Data page an admin overrides a table's retention (days, or **Keep everything**), and the override wins over plugin updates that declare another value until the admin clears it. Before saving a value that drops partitions, the page previews them: how many, their dates, rows and bytes. Each table shows its retention and where it comes from: an admin's override, the plugin, or the workspace default. That default, `DATA_ANALYTICS_RETAIN_DAYS` (0 keeps everything, the default), applies to tables whose plugin sets none, and admins change it in **Settings → General → Analytical tables**. The nightly run uses the effective value. Overrides and default changes are recorded in the data audit (`table_retention_override`, `analytics_retention_default`). New routes: `PUT` and `DELETE /api/data/datasets/:id/tables/:table/retention`, and `GET …/retention/preview?days=N`.
- Plugin settings can be typed: a manifest's `config` field may set `type` (`string`, `boolean`, `number`, `integer`, `enum`, `cron`, `url`), `options`, `required`, `min`, `max` and `pattern`. The plugin's page shows a switch, a number field or a list of choices for them and checks each value as you type, and the server refuses a save that doesn't fit. Values are still stored as strings, and a field without a type is free text as before (ING CB-395)
- A plugin's settings save as you change them, with **Saving…**, **Saved** and the reason when a save is refused, and only values that pass their check are sent. **Undo** and **Redo** (Ctrl+Z or ⌘Z, Ctrl+Shift+Z, ⌘⇧Z or Ctrl+Y) step through the saves made on the page (ING CB-398)
- Saving a running service plugin's settings no longer restarts it on every pause in typing: each save is stored at once, and the plugin restarts once, about 10 seconds after the last save, or at once with **Apply now** or when you leave its page. The page says when the change will apply and when it has. A Socio that stops before then applies the stored settings when it starts (ING CB-398)

### Changed

- Each installed plugin has its own page, `/plugins/<id>/manage`, and **Plugins → Installed** is an overview that links to them. The page lays out the plugin's status, who can use it and its settings as Settings cards, and puts **Uninstall** apart in a danger zone that asks for the plugin's name. The replica count is no longer an admin control: the **Scale** control and `POST /api/plugins/<id>/scale` are gone, and the operator sets `service.replicas` in the manifest (ING CB-393, CB-394, CB-396, CB-397)

## v0.44.0 (2026-11-17)

Workspace bundles now import into a running server, with no downtime, and renumber around issues already filed on the target. The Schedules list becomes a searchable, sortable grid like People, and cancelling a schedule asks you to type its name first.

- Schedules is a grid like People, and each row's actions target that row; cancel confirms by name (CB-392)
- Workspace bundles import into a running server from the command line, with no stop
- Bundle imports renumber an issue whose number is already taken on the target

### New

- **Workspace bundles import from the command line without stopping the server.** `bundle-cli.js import <dir> --as <operator id> --live [--apply]`, run in the target's app container, hands the import to the running server over a Unix socket private to the app's user (no network port) and prints the same report. The server checks that `--as` is an operator and runs the web import's own code: the same backup check, one import at a time, the same log lines, with `import_runs.via` set to `cli`.
- **Workspace bundles renumber around issues filed on the target.** A new source issue whose number a live issue filed on the target holds is now imported under the target's next free number. The dry run lists it as `renumber CB-388 → CB-393 (CB-388 here is another issue)`. Every mention and link of it in imported text uses the new number, the issue notes its source number, and later imports update the same issue. `--keep-numbers-strict` (`"keepNumbersStrict": true`) keeps the old conflict.

### Changed

- **The Schedules list is a data grid, like People in Settings (CB-392).** Both now use one shared grid: search by title, socio or job, filter by status and socio, and sort by title, status, next run or last run, with a Goal column and a card per schedule on a phone. Each row's run, pause, resume and cancel sit in its own ⋯ menu named for that schedule, and cancel, which can't be undone, asks you to type the schedule's title first, on the list and on the schedule's page.
- `bundle-cli.js` takes BACKUP_DIR as the server does: unset, it is `data/backups` (it was `backups` next to the database), so the offline import checks the same backup status the server writes.

### Upgrading

- The `bundle` schema's migration 2 adds `import_runs.via` (expand only).

## v0.43.0 (2026-11-17)

Telegram topics answer queued messages once, under each sender's name. Signed-out phones stop getting notifications sooner, and the audit says why each device was signed out. A job approved during a storage outage no longer disappears; its socio can inspect and retry it. Removal backups expire after 30 days.

- Messages that waited behind a running turn in a Telegram chat are answered once, not again by an empty extra turn (CB-303)
- Socios can inspect a job's saved state and retry a failed job; a retry stores only the code the user approved (CB-336)
- Phones whose app session ran out stop getting push notifications within the hour (CB-379)
- Each device sign-out in the audit says why: a password reset, an admin, deactivation, signing out everywhere (CB-379)
- Admins set how long the Socio app keeps a phone's copy without contact, the app lock and notification text (CB-379)

### New

- **Inspect and retry jobs (CB-336).** A job approved while file storage was down used to vanish: the approval failed as it wrote the code, nothing was recorded, and every job tool answered "Job not found." Now the approved version is recorded anyway, its code shows as missing under Schedules & jobs (with **Restore code and run**), and runs say why they can't start. Socios get `job_inspect` (the job's version, whether its code is stored and matches what was approved, its last run and error, and a save that was approved but never recorded) and `job_retry` (stores the approved code again when it is missing or changed, saves an approved job whose save failed, then runs it). A retry only ever writes the code the user approved, checked against the version's digest; new code still goes through `job_save` and approval. A refusal (the data space full, a rate limit) still records nothing.
- A service plugin can declare analytical tables in its manifest, with their kind, date partitioning and how many days to keep: install, enable and **Update to <version>** make them or add new columns, and refuse a change of kind, partitioning or a column's type. Partitions past a table's retention are retired at the nightly run and their files deleted two days later; the Data page shows the retention (CB-387)
- Analytical queries take DuckDB's `query_table('t')` and `query('SELECT …')` with constant strings, reading the tables they name; the SQL inside `query()` is held to one read-only SELECT (CB-387)
- **Admins set the Socio app's policy (CB-379).** Settings → General → **The Socio app on phones** sets what the workspace manifest (`/.well-known/socio/workspace`) tells the app: the days without reaching the workspace before a phone's copy locks (1 to 365) and the days after that before it is erased (7 to 365), whether the app lock is required, and whether notifications may show message text. Each is saved over a new variable, `AUTH_APP_LEASE_DAYS`, `AUTH_APP_WIPE_DAYS`, `AUTH_APP_LOCK` and `AUTH_APP_NOTIFICATION_TEXT`, whose defaults are the app's own (30, 30, off, on), so nothing changes until someone sets one. `PATCH /api/settings` takes `appPolicy` (the ones left out stay as they are), and `GET /api/state` gives the policy in force. The app reads it when it signs in; today's app follows the lock and erase periods, and the app lock and notification text once a version supports them.

### Changed

- **Device sign-outs in the workspace audit say why (CB-379).** Each row now reads `<device>; <signed_out|revoked|revoked_and_erase>; <why>`: from the person's Devices list, by an admin from the person page, an admin signing out all their sessions or ending the device's last session, deactivation, leaving the workspace, signing out on the device, signing out everywhere or of the other sessions, a password change or reset, or the device's last session ending another way. A person's Activity tab shows it.
- **`GET /api/auth/session` gives the Socio app its device codes (CB-379).** For a request with the app's install id (`X-Socio-Install`) whose device is refused, it answers 401 with `code` (`session_expired`, `session_ended`, `device_revoked` or `deactivated`) and `error`, as the session check does, with the sign-in view (`provider`, `branding`, `user: null`) beside them. The web's answer, a signed-in answer, and one for an install id the server doesn't know are unchanged (200). `GET /api/auth/devices` answers the same codes as before, so the app can confirm a code on either.
- README, LICENSE, THIRD_PARTY_NOTICES and the socio.sh footer now state that Socio, Socio.sh, Erden, and Erden.sh are trademarks of Ingenio Ventures Inc.; the license terms are unchanged

### Fixed

- In a Telegram chat, two or more messages sent while a socio was answering got a second, empty turn after the one that took them all, and the socio answered again with nothing new; that turn no longer runs. Tests now cover two linked people in one forum topic, and in a room's topic, where a message queued mid-turn is stored with its own sender, not the turn's starter (CB-303)
- **Expired device sessions lose their push subscriptions (CB-379).** Every hour each server removes the push subscription of any app device left with no live session, so a phone whose 30-day session ran out gets no more notifications without waiting for that person's next sign-out.
- **One person's device sign-outs and push changes take turns across servers (CB-379).** They already ran one at a time within a server; during a start-first upgrade, when two servers share the database, each now also holds a lease row in the auth database for its turn (renewed while it works, and running out after 15 seconds if its server stops). A turn that can't get the lease within a minute goes ahead and reports it.
- **A sign-in that finishes while its person is being deactivated ends at once (CB-379).** Once a new session is saved, the ban is read again; a session made after deactivation's last pass is deleted, and its device erases its copy, audited as `system`.
- **A sign-out on the device stays best effort for the audit (CB-379).** Better Auth ends the session first; a failed audit is reported and never keeps the device signed in. Tests now hold this.
- **Permanent removals' backups now expire (CB-391).** Each permanent removal (CB-360) copies what it deletes into `BACKUP_DIR/purge-<time>/`, and nothing ever removed those folders, so deleted data stayed in the backups for good. Now the first scheduled backup after 30 days removes them (`PURGE_BACKUP_DAYS`, 1 to 365, or an admin's choice in **Settings → General → Backup schedule**). Younger ones, one whose cleanup still waits for `purge --resume` (or whose `cleanup.json` can't be read, which is logged), and every other backup are untouched; `pnpm run backup` by hand leaves them for the next scheduled run. They were never sent off-site, so there is nothing to remove there.
- **A workspace bundle import no longer stops at a number held by a deleted issue (CB-380).** When the only issue on the target under a bundle issue's number was filed there and then deleted, the import used to report a conflict and skip the bundle's issue, and there was no way to free the number. Now the dry run lists it as `replace deleted CB-12 here (deleted <date>)` and counts the bundle's issue as a create; applying removes the deleted issue for good, with its comments, history, attachments, votes, links, triage and other rows, as the import starts, before it writes anything else. A live issue, or a deleted one an import brought, is still a conflict.

### Upgrading

- The auth database gets migration 15 (`device turns across processes`, expand only): `auth_device_turn`, one lease row per person whose device turn is under way. The previous release ignores it and takes no lease, so turns are ordered across servers from the first upgrade where both run this release.
- New optional settings: `AUTH_APP_LEASE_DAYS`, `AUTH_APP_WIPE_DAYS`, `AUTH_APP_LOCK` and `AUTH_APP_NOTIFICATION_TEXT` (docs/SETUP.md). The server refuses to start with a value that isn't one.
- Optional: `PURGE_BACKUP_DAYS` (default 30) sets how long permanent removals' backups stay, until an admin changes it in Settings (CB-391).

## v0.42.0 (2026-11-17)

People can now leave a workspace on their own, and Socio is now published by Ingenio Ventures Inc. under a Sustainable Use License instead of MIT.

- Leave workspace, under Settings → Account → Profile, ends your membership and signs you out everywhere (CB-383)
- Socio's license is now the Sustainable Use License, modeled on n8n's, with Ingenio Ventures Inc. as licensor (CB-385)
- Removing a person for good keeps its backup copy in the same folder as the other backups (CB-360)

### New

- **Members can leave a workspace on their own (CB-383).** Settings → Account → Profile → **Leave workspace** ends the person's membership: they can't sign in again unless an admin reactivates them, and every session and device of theirs ends, including the Socio app, which erases its copy. What they made stays with the workspace, where admins can transfer it under Settings → People. The last operator and the last admin can't leave (operators don't count as admins here, since on a hosted workspace the operator is the host). The app's API is `GET`/`POST /api/account/leave`, described in `@socio/shared/leave-workspace`.

### Changed

- **New license and publisher (CB-385).** Socio's own code moves from the MIT license to the Sustainable Use License, modeled on n8n's: anyone may run and modify Socio for their own internal business, non-commercial or personal use, but not sell it or offer it to others as a commercial product or service. Ingenio Ventures Inc. replaces cbnsndwch LLC as the copyright holder and publisher in `LICENSE`, `README.md`, `SECURITY.md`, `CONTRIBUTING.md`, `THIRD_PARTY_NOTICES`, every package's `license` field, the `author` field where a package has one and the images' OCI labels (`org.opencontainers.image.vendor` and `org.opencontainers.image.licenses`). Code that came from OpenDots stays under its MIT license, whose notice is kept in `LICENSE`, and the other third-party components keep theirs.

### Fixed

- **A person's permanent removal keeps its backup with the others.** Removing a person for good (CB-360) copies the database first. Without `BACKUP_DIR`, that copy went to a `backups` folder beside the database, while the backups and the bundle import use `data/backups`; a `BACKUP_DIR` with spaces around it was also taken as written. It now reads `BACKUP_DIR` the way the backups do, so every copy lands in the same folder.

## v0.41.3 (2026-11-16)

Workspace bundle import no longer turns `#n` in issue text into links to the source board.

- `#524` and other `#n` shorthand survive a bundle import as written (CB-380)

### Fixed

- **Bundle import leaves `#n` alone (CB-380).** Importing a workspace bundle rewrote `#n` in issue bodies, resolutions and comments into `[#n (<source>)](…/issues/CB-n)` when issue n wasn't copied. In real data those are mostly GitHub pull request numbers, so the rewrite corrupted them. `#n` is now kept as written; `CB-n` mentions and links are still rewritten as before.

## v0.41.2 (2026-11-16)

This release carries everything in v0.41.0 and v0.41.1, and starts on every site that sends its backups off-site, which v0.41.1 did not. Deployments go from v0.40.0 straight to this one.

- Socio starts again where backups are sent off-site (CB-380)

### Fixed

- **Socio starts where backups are sent off-site (CB-380).** v0.41.0 and v0.41.1 stopped at startup with "BACKUP_S3_ENDPOINT needs DATA_ENCRYPTION_KEY" on any site with `BACKUP_S3_ENDPOINT` set: the workspace bundle import read its backup folder through checks meant for the off-site copy. It now reads only `BACKUP_DIR` (default `data/backups`), the folder the backups write to, so an import's "backup in the last 15 minutes" check reads the backup that just ran, off-site copy or not.

### Upgrading

- Skip v0.41.0 and v0.41.1: v0.41.0's images were never all published, and v0.41.1 doesn't start on sites with off-site backups. Upgrade from v0.40.0 straight to this release, and follow v0.41.0's Upgrading notes, which all apply here. A site that already ran v0.41.1's migrations before it rolled back needs nothing more: they are expand-only, and this release finds them done.

## v0.41.1 (2026-11-16)

This release carries everything in v0.41.0, whose images could not all be built, so deployments go from v0.40.0 straight to this one.

- Every change of v0.41.0, with all of its images published

### Fixed

- **The coding image builds again.** v0.41.0's coding sandbox image (`socio-coding`) failed to build twice: three build stages shared corepack's cache at once, and one stage's permission pass walked into another's temporary files as they were moved away. The stages now take turns with that cache. Nothing else changes.

### Upgrading

- Skip v0.41.0: its tag exists, but its coding sandbox image was never published, so it was never deployed. Upgrade from v0.40.0 straight to this release, and follow v0.41.0's Upgrading notes, which all apply here.

## v0.41.0 (2026-11-16)

Dataset tables can keep less row history, service plugins can keep append-only history in analytical tables queried with DuckDB, and backups no longer grow in memory with the data.

- Dataset tables can keep no row history, history can be kept for a number of days, and a dataset's file can be compacted (CB-369)
- Service plugins can keep append-only history in analytical tables, stored as Parquet and queried with DuckDB alongside their SQLite tables (CB-369)
- Backups keep their memory flat however large the data grows, so they no longer risk being killed for memory (CB-378)
- Operators can copy chosen issues, Spaces and pages from one Socio to another with workspace bundles (CB-380)

### New

- **Workspace bundles (CB-380).** Copy a chosen set of issues, Spaces and pages from one Socio to another. `bundle-cli.js export` reads a snapshot of the source, never its live database. It takes explicit lists of issue numbers, Space ids and page ids, and it requires a deny-list of Spaces it must never read: if the selection reaches one of them, it refuses. On the target, an operator imports in the running server (`POST /api/operator/bundles/import`). The import is a dry run by default, and its report lists counts, authors, rewritten links, conflicts and sensitive details to review. Applying needs a backup from the last 15 minutes, and copies the database first. Ids, issue numbers and timestamps are kept. People are matched by email, and anyone else gets an "Originally by" byline. Mentions of issues that weren't copied link back to the source, and code is left as it is. Page images are sealed again with the target's key. Nobody is notified and no model is called. Running the import again only adds or updates what changed at the source, and edits made on the target always win. See Operator help, Workspace bundles.
- **Row history you can bound (CB-369).** A table made with `"history": false` (the data API, or a plugin's manifest, which may now declare its tables) keeps nothing its writes replace, for marts rebuilt from other tables; its owner, an admin for a plugin's dataset, or the plugin itself switches an existing table on or off. A dataset's **Row history** setting on the Data page keeps history for 7 to 365 days (or `historyDays` through the API); the default keeps everything, as before. Each night, between 02:00 and 06:00 server time, the leading runtime deletes what is past that, and what tables without history still keep, audited as `history_prune`. **Compact file** gives the freed space back (SQLite `VACUUM`) at the next nightly run. See SETUP.md, Row history.
- **Analytical tables for service plugins (CB-369).** A plugin's own dataset can hold append-only tables stored as compressed Parquet beside it and queried with DuckDB in a separate process: declare one partitioned by a date column, append up to 200,000 rows per call (NDJSON, idempotent with `x-cb-append-id`), copy an existing table across with `append-from`, and join both kinds of table in one read-only `POST …/analytics/query`. Their bytes have their own budget per owner (1 GB), apart from a person's data. They are in every backup, copied once and hard-linked into each run, and sent off-site once, sealed. Admins see each table's partitions on the Data page and query them there, and tune the limits in **Settings → General → Analytical tables**. `DATA_ANALYTICS_MODE=off` turns them off. See SETUP.md, Analytical tables.
- **Cancel on the new device ends an Add a device claim (CB-352).** `POST /api/auth/device/pair/cancel { claimId }`, with the claim id only the claiming device holds, ends the claim and its QR code at once; the web page shows it refused. It always answers the same, so it tells nothing about other claims.
- **Sign-in links and codes by email (CB-352).** Where email is set up (`SMTP_URL`), **Sign-in links by email** in Settings → Access can now be turned on. Then "Send me a sign-in link" on the web, the admin's **Send sign-in link by email**, and the Socio app's sign-in codes all go to the account's own address, ahead of Telegram. The message holds the link or code and nothing else about the person. A link opened from email signs in as `link:email`; turning email links off ends those sessions and stops emailed links that haven't been used. People whose only way in was email are listed before the change is saved.
- **The workspace manifest for the Socio app (CB-352).** `GET /.well-known/socio/workspace` is public, reads no cookie, and is cached a minute. It says which workspace this is (a random id that never changes), its name and logo, the server version and protocol, and the ways in the app can offer now: password, passkey, the sign-in sheet, sign-in codes (by email, by Telegram while the bot runs, or none) and Add a device. It also gives the app's lease and notification policy, for now the app's defaults: 30 days to the lock, 30 more to the erase, no app lock, message text in notifications.
- **The app learns why it was signed out (CB-352).** For a request carrying the app's install id, the session check's 401 now says `session_expired`, `session_ended`, `device_revoked` (sign out and erase) or `deactivated`. The web's 401 (`sign_in`) is unchanged.
- **Your devices, and signing one out (CB-352).** The Socio app's devices are listed for the person (`GET /api/auth/devices`, the one asking marked) and for admins beside their sessions (`GET /api/accounts/:id/devices`). **Sign out this device** and **Sign out and erase** (`DELETE …/devices/:id`, `?erase=1`) end its sessions; the device then says it was signed out, or erases its copy. Sign out everywhere, signing out on the device, a password change that signs the other sessions out, a password reset, an admin's sign-out of a person's sessions, and deactivation (which erases) end the person's devices too. Each is in the workspace audit: before anything ends for a sign-out from the Devices list, an admin's, or deactivation; right after Better Auth ends the device's last session for the rest (a failed audit there never keeps a device signed in), and the device's push subscription is removed with it, so a signed-out phone gets no more notifications. The app says which push subscription is its own (`PUT /api/auth/device/push`).
- **Invites that open the Socio app (CB-352).** With **Invites open the Socio app** on (Settings → General, over `AUTH_APP_INVITE_LINKS`, off by default), an invite or password link is a link-domain link, `https://link.socio.sh/app/i/<workspace>#t=…`, with the token only in the fragment. The link page shows the workspace's address and opens the app, or this workspace's password page. A production invite never carries a port: a workspace off https or its default port keeps the web's own link, and `AUTH_APP_PREVIEW_LINKS` makes them preview-build links instead. Signed in on the web, a person can also have the workspace's app link sent to them (`POST /api/auth/device/send-link`), by email or Telegram, as limited as sign-in links. It fills in the workspace and signs nobody in.
- **Add a device (CB-352).** Where the Socio app can reach the workspace, the account menu offers **Add a device**: a QR code for the app, blurred until **Show**, with its countdown and **New code**. When a phone scans it, the code goes and the page asks **Sign in on a new device?** with the device's type and time: type the 6 digits the phone shows (three wrong tries end it), or choose **Not my device**. Leaving the page ends the code. **Send me a link for the app** sends the workspace's app link to your own email or Telegram.
- **Your devices with the Socio app (CB-352).** Settings → Account lists your phones with the Socio app (platform, how it signed in, last seen) with **Sign out this device** and **Sign out and erase**, each after a confirm that says what it does; erasing removes the workspace's copy from the device, unsent work included, the next time it connects. Admins see a person's devices, with the same actions, on the person's Sign-in & devices tab.
- **Get the Socio app (CB-352).** Where the workspace sends links for the Socio app (Invites open the Socio app), the account menu has **Get the app** for everyone: the workspace's QR code to show a colleague. A phone's camera opens the app with the workspace filled in, and they sign in as themselves; the code carries nothing that signs anyone in. On a phone's browser, a dismissible banner offers the app. `GET /api/auth/device/app-link` gives the signed-in web that link.
- **Signing in to the Socio app from its sign-in sheet (CB-352).** The app's sheet lands on the web's **Sign in to the Socio app on iPhone?** page (`/device/continue`). Signed out, it shows the workspace's sign-in first, without "Create an account", and a provider's sign-in comes back to it. Signed in, it names the account and does nothing until **Continue**, which approves the app's request from this browser and hands the app its one-time code. **Cancel** approves nothing.

### Changed

- **Development builds of the Socio app get their links on their own host (CB-352).** The link domain serves development links only on `link-staging.socio.sh`. Sign-in sheet callbacks, Add a device QR codes and sign-in code links for a development build now use `AUTH_APP_LINK_HOST_DEV` (default `link-staging.socio.sh`); production and preview keep `AUTH_APP_LINK_HOST` (default `link.socio.sh`). One server serves both kinds of build. The server refuses to start if the development host is the production one. `AUTH_APP_DEV_LINKS=true` (off by default, refused with `NODE_ENV=production`) lets Add a device make QR codes for a development build, so the app can be tested against a local server; `POST /api/auth/device/pair` takes an optional `variant`.
- **A QR code encoder for the web (CB-352).** The web now ships `uqr` 0.1.3 (MIT, no dependencies), declared in `packages/client` and at the root as the client README asks, for the coming Add a device and "Get the app" QR codes. Nothing uses it yet.

### Fixed

- **The app's sheet sign-in resists leaked start links (CB-352).** The start URL's challenge and state can reach access logs, and so can the Continue page's request id. Each challenge and each state now starts one request only (kept 30 days); a copy gets the same answer as any bad link. The approval belongs to the sheet browser that started the request, through a 10-minute httpOnly cookie, so a request id from a log can't be approved in another browser. None of these values, nor a code, appears in Socio's logs.
- **Release notes' issue links open Socio's own board (CB-381).** The issue keys in the release notes, What's New and the early-access features in Settings name issues on Socio's product board. They linked to the board of the instance showing them, so anywhere else a link to `CB-157` opened that board's own, unrelated issue 157. They now open on `https://brain.ingenioventures.com` in a new tab, and stay local links on that instance itself. Every other issue link is unchanged.
- **Backups no longer grow with your data (CB-378).** The in-app backup (scheduled, by hand and before upgrades) streamed only its SQLite copies; the object mirror and the off-site copy read each file and object whole, and sealed the database in memory, so its memory grew to several times the largest file and a 2 GB container could kill it. They now stream, a megabyte at a time: on a test with 400 MB of database and 1 GB sent off-site, the backup's peak memory went from about 1.8 GB to under 100 MB, about what it is with a quarter of the data. Backups, the off-site layout and the sealed format are unchanged, and `pnpm run backup open` reads old and new files, now in flat memory as well. The off-site copy seals each file into `BACKUP_DIR/offsite.sealed.tmp` before sending it, so `BACKUP_DIR` needs room for one more copy of the largest database file while it runs.

### Upgrading

- The data space gets migration 11 (`dataset history retention`, expand only): two nullable columns on `data_datasets`, `historyDays` and `compactRequestedAt`. It runs at boot under a start-first deploy; the previous release reads and writes datasets without them. No dataset file changes until someone sets a history limit, switches a table's history off or asks for a compaction. Going back a release keeps the settings unused: nothing is pruned, and a column added to a table without history by the previous release turns that table's history back on.
- The data space gets migration 12 (`dataset analytical bytes`, expand only): `data_datasets.analyticalBytes`, 0 for every dataset. No dataset file changes until a plugin makes an analytical table, which waits until the previous release has stopped. Wherever a plugin uses analytical tables, give the app's container about 1.3 GB more memory (`DATA_ANALYTICS_QUERY_CONCURRENCY` × `DATA_ANALYTICS_QUERY_MEMORY_MB` plus 256 MB), and keep `USER_DATA_DIR` on local disk. The backup volume gets a `parts/` mirror. Going back a release leaves the parts on disk and in backups but unread, and lists the hidden `_olap_tables` and `_olap_parts` as tables of those datasets.
- The auth database gets migration 12 (`sheet requests: unique and bound to their browser`, expand only): unique indexes on `auth_device_request.challenge` and `state` (a later request with the same challenge or state, such as a retried start URL, is deleted first, even if still live; that sign-in must be started again in the app) and a `browserHash` column. Start rows are now kept 30 days (the challenge and state stay taken) instead of about 20 minutes. The browser binding holds once no previous-release instance serves `/api/auth/device/approve`; during a start-first rollout, an old instance can still approve without it. A request started on the previous release can't be approved by the new one and must be started again.
- The auth database gets migration 14 (`push endpoints to clean up`, expand only): `auth_device_push_leftover`, the push endpoints a device no longer holds whose subscriptions are still to be removed. The previous release ignores the table.
- The auth database gets migration 13 (`sign-in link channels`, expand only): `auth_link_via`, which channel each sign-in link went by (a hash of its token, kept while the link lives). A link sent before the upgrade counts as Telegram's, as it was. An emailed link carries its token sealed with the server's secret, which the previous release can't open, so it can never redeem one, as sent or altered: an emailed link opened on a previous-release instance (during a start-first rollout, or after a rollback) fails and must be asked for again. Turn email links on once no previous-release instance serves sign-in.
- The database gets a new migration set, `bundle` 1 (`import runs and map`, expand only): two new tables, `import_runs` and `import_map`, which record what a workspace bundle import brought in. It runs at boot under a start-first deploy; the previous release ignores both tables, and nothing is written to them until an operator applies an import (CB-380).

## v0.40.0 (2026-11-16)

Spaces can be renamed, from their Settings or by a socio, and keep every page and link. Operators take note: the calendar is no longer offered by default, so add `bundled:calendar` to `PLUGIN_CATALOGS` to keep offering it.

- **Operators:** no plugin is offered by default any more; add `bundled:calendar` to `PLUGIN_CATALOGS` to keep offering the calendar (CB-371)
- Rename a Space from its Settings, or ask a socio to, and keep every page and link (CB-366)
- A socio's computer is told how to download data space files and upload them back, and a company socio's `shared/` path no longer leads its scripts to a 404 (CB-361)
- Deleting a Space checks the person's rights again as it runs, and a socio's "Space already exists" refusal in a shared chat no longer names someone's private Space
- Service plugins can take a SaaS's webhooks on their own origin, and admins update a plugin to its catalog's new version in place, keeping its data (CB-370)

### Breaking

- **Operators: the calendar is no longer offered by default (CB-371).** An instance now offers exactly what `PLUGIN_CATALOGS` lists. No plugin is offered just because Socio ships it: the calendar, until now offered on every instance, is offered only where `PLUGIN_CATALOGS` lists `bundled:calendar`, like every other catalog entry. Unset, empty or `off`, **Plugins** offers nothing. An installed calendar is not touched: it stays installed and keeps working as before, with its audience, settings, events, tools, feeds and connected-agent scopes (`plugins:calendar:read` and `plugins:calendar:write` stay listed on every instance, so agents can still be connected to an installed calendar that is no longer offered). Without the offer, **Plugins → Installed** marks it "no longer in the catalog", and once uninstalled it cannot be installed again until it is offered. `-bundled:<id>` is still accepted, and still refuses to boot for an unknown id or one also listed, but it now takes nothing away. `bundled:calendar` is a catalog the operator sets, so `PLUGIN_CATALOG_HOSTS` and `PLUGIN_CATALOG_DENY_HOSTS` apply to it. No migration: the previous release runs on the same database. Help: [Plugins](/docs/admin/plugins).

### New

- **Public webhooks for service plugins (CB-370).** A service plugin's manifest can declare `webhooks: [{ path, method?, maxBodyBytes?, perMinute? }]`: exact paths on its own origin that the apps proxy serves with no session, through the existing public edge, so a SaaS such as a CRM or Stripe can call the plugin without a tunnel of its own. Each path takes one method (`POST`, or `GET` for a single OAuth callback), is rate-limited (default 120 a minute, at most 600) and size-limited (default 256 KiB, at most 1 MiB), and gets the body byte for byte. Cookies, forwarding headers, every client `x-cb-*` header and a socio's credential are stripped, no identity header is added, and the ingress attaches the plugin's proof. The plugin verifies the sender itself, from a signature over the raw body or its OAuth `state`. A path the manifest doesn't declare still needs a session. See docs/PLUGINS.md, "Public webhooks". No migration. A plugin installed before this gets its webhooks, with no reinstall, when the catalog lists a version that declares them and an admin updates it (below).
- **Update a service plugin in place (CB-370).** When the catalog lists a different manifest for an installed service plugin (a new version, image, permissions, datasets or webhooks), its card under **Plugins** shows **Update to** with the new version (`POST /api/plugins/<id>/update`, admins). Update adopts that manifest without an uninstall: the plugin's data, datasets, settings it still declares, audience, replicas and sessions stay, an enabled plugin's service moves to the new image with a new identity version, and when the runtime refuses nothing else changes (new datasets the version declares stay, as on a failed install). Every runtime of a deploy serves the updated webhook paths at once. Its sockets close, its data tokens end and socios' grants are checked again. Every update is in the workspace audit with both versions and the webhook paths before and after. A restart or a new catalog file alone never changes what an installed plugin serves. A webhook request reaches only a service running the installed manifest's revision, and only its tasks of the current container (image, settings and secrets), so neither an update's rollout nor a change racing it on another runtime lets other code answer a public path (it answers 502 until they agree; a racing change is provisioned again from the database). This needs the apps runtime and socket proxy of this release: service and task listings carry a `SocioRevision` digest in place of the removed environment, and plugin services a `socio.plugin.revision` label.

- **Rename a Space (CB-366).** A Space's **Settings** tab has a **Name** field for its editors (workspace admins edit every Space): rename it there, or ask a socio, which now has `rename_space` for a Space it was given, on behalf of one of that Space's editors. Only the name changes. Its pages, chats, memory, people and who sees it stay as they are, and every link keeps working, because links name the Space's id, not its name. The name follows the rule for a new Space (1 to 60 characters, trimmed), and a socio won't take the name of another Space it may use in that chat (it never names a Space the chat can't see). Members and readers are refused (403), and someone who can't see the Space gets the 404 of one that isn't there. Each rename is recorded in the workspace audit (`update` on the Space). API: `PATCH /api/spaces/:id` with `{ "name": "…" }`. No migration.
- **Devices and 30-day sessions for the Socio app (CB-352).** The app sends each workspace a random install id of its own (`X-Socio-Install`), and the server keeps only its SHA-256, never the id. A sign-in from the app, by password too, belongs to that device and lasts 30 days, renewed to 30 at most once a day, with the cookie saying so; web sessions keep seven days and the same cookies. A device belongs to one person: another person signing in with the same install id gets a device of their own, and nobody else's session ends because of it. A session made without an install id (any session from before this release) stays as it is, with or without one later. A device that is signed out takes its sessions with it, including on Better Auth's own endpoints, and a sign-in without "remember me" is never renewed into a lasting cookie. A request from the app that is refused now records why (the session expired or ended, the device was signed out, the person was deactivated), for the coming 401 codes. Each workspace now has a random id of its own, made once, for the coming workspace manifest. Workspace apps and plugins never receive the install id.
- **Sign in to the Socio app through the system sign-in sheet (CB-352).** The app opens the workspace's own sign-in in the phone's sign-in sheet (`/api/auth/device/start`, with a PKCE challenge). A person already signed in there approves it with one click on the coming Continue page (`/api/auth/device/approve`), and the browser is sent to `link.socio.sh` with a one-time code in the link's fragment, never its query. The app redeems the code with its verifier (`/api/auth/device/redeem`) for a 30-day device session. That session carries the approving session's sign-in method, so turning that method off in the access policy ends it too. A code works once, for 5 minutes, only for the app build that asked; a wrong verifier uses it up. It stops working when the approving browser signs out or the person is deactivated. Codes are stored only as hashes and never logged. Each such sign-in is recorded in the workspace audit and sends the person a "New device signed in" notice. `AUTH_APP_LINK_HOST` (default `link.socio.sh`) points the links at a test bench's own host.
- **Add a device by QR code, confirmed with 6 digits (CB-352).** A person signed in on the web makes a QR code (`/api/auth/device/pair`). It is a `link.socio.sh` link with a 12-symbol pairing code in its fragment, good for 5 minutes, and a new one voids the last. The new device claims it (`/api/auth/device/pair/claim`). The server then makes 6 random digits that only that device is shown, with the account it would sign in as. The web shows the device's type and time (never the digits), and the person types the digits there. Only the web session that made the QR code can answer it. Three wrong tries, "Not my device", 2 minutes, or the page closing ends the claim and its QR code, and there are at most 10 tries per 15 minutes per session. So a QR code seen on a shared screen and claimed by someone else first gets them nowhere: the person, whose own device was told "already used", has no digits to type. The new device then gets a 30-day session carrying the web session's sign-in method, recorded in the audit with a notice to the person. Links are for the production app, which needs the workspace on https at its default port. `AUTH_APP_PREVIEW_LINKS=true` makes them for the preview build instead.
- **Sign-in codes for the Socio app, by Telegram or email (CB-352).** In the app, a person enters their email and gets an 8-symbol code (`/api/auth/device/code`). It goes to their linked Telegram, or to their email while an admin has **Sign-in links by email** on, with a link that fills it in on the device that asked. The code works once, for 15 minutes, only in that app (PKCE), with 5 tries per request, counted in the database so a restart doesn't reset them. An email with no account gets the same answer, tries and refusals, as fast. Requests share the web's limits (5 per 15 minutes per address, 3 codes per account). A code works only while its channel still reaches the same recipient: unlinking that Telegram, or linking another, kills it. The device's session is a sign-in link session (`link`, or `link:email` by email), so the access policy ends it with its method. The web's "Send me a sign-in link" is unchanged.
- **Sign-in links by email, an opt-in access policy key (CB-352).** Settings → Access has a new **Sign-in links by email** toggle, off by default. It can be turned on (with the usual step-up) only once an email channel delivers sign-in links (the coming email channel, which needs `SMTP_URL`), and turns off by itself if that goes away. Its sessions get their own sign-in method, `link:email`, so turning it off ends only those. While it's on it counts as a way in for every account, so turning it off warns about, and signs out, people whose only way in was email. Nothing sends email links yet; the coming email channel uses this switch.

### Changed

- **The device sign-in contract (CB-352).** `@socio/shared/device-sign-in` holds what the coming device sign-in endpoints (`/api/auth/device/*`), the workspace manifest (`/.well-known/socio/workspace`), the link domain (`link.socio.sh`) and the native app agree on: request and answer schemas, the code formats (one alphabet without look-alike characters, shown in groups of four, and Add a device's 6 digits), PKCE (S256 only), install ids, the refusal codes the app words, and the links' shape, with codes and tokens in the fragment only. Nothing uses it yet, so nothing changes for anyone.
- **Sign-in codes have their message (CB-352).** The channels that carry sign-in links (Telegram, and email next) can now carry a sign-in code the Socio app asked for instead: "Your Socio sign-in code: ABCD-EFGH. Only type this into the Socio app on your own device. It works once, for 15 minutes." with a link that fills it in on that device. Links keep their message, word for word. Nothing sends codes yet.

### Fixed

- **Settings → Secrets is easier to read.** In Settings → Secrets, each plugin's and app's secrets are one aligned list, required ones first, each showing whether it is set (and when) with its action in a fixed column; it stacks on a phone, and "Rotate identity" moved to the plugin's footer. Values stay write-only (CB-377).
- **Deleting a Space checks who may again as it runs.** A delete waiting behind another change (an editor removed, a grant rolled back) is now refused when that change left the person without the right to delete it, as renaming already was. Before, the check ran only when it was asked, so such a delete still went through.
- **A computer's scripts can find the data space's file routes (CB-361).** The routes already existed, but no socio was told about them, so a socio that wanted to build a PDF from files on its computer guessed URLs and got 404s. `computer_exec` now describes them: `GET $CB_DATA_URL/files?prefix=` lists files, `GET $CB_DATA_URL/files/raw?path=` returns a file's bytes, and `PUT $CB_DATA_URL/files` with `{ path, content, encoding: "base64", mediaType }` saves one, all with `Authorization: Bearer $CB_DATA_TOKEN`. A company socio's `files_copy` names its shared folder `shared/<name>`, while its computer's token names the same file `<name>`. The tool descriptions now say so, and a read of `shared/<name>` from the computer that finds no file says which path to use. Access is unchanged. No migration.
- **A session with no recorded sign-in method no longer outlives the access policy.** Sessions from before the access policy (CB-124) recorded no sign-in method and were let through, so turning a method off didn't end one that a person with another way in kept using (sessions slide, so they could last indefinitely). Such a session is now refused, as is any new session from a way in Socio doesn't recognize. People with one sign in again, once.
- **`create_space` no longer names a private Space in a shared chat.** A socio refuses a new Space whose name another Space already has only when everyone reading the chat can see that Space, as `rename_space` does. In a room, the person's private Spaces are never named in the refusal (the create dialog allows a repeated name too). In their own chat, every Space they see still counts.
- **Iggy's avatar no longer has palm trees (CB-298).** The two palm trees left beside Iggy after CB-295 are gone from the web art and the mobile app's avatar pictures, so only the iguana shows on the theme's background.
- **Tests that failed only on a busy machine pass there too.** The logo upload test waits for the file to be read instead of 20 ms; the telemetry opt-out scan parses only modules that name CopilotKit; the scheduled backup test waits for the backup's report instead of polling for a second; the backup and row history tests keep their files in memory where there is a tmpfs, so they don't wait on a shared disk; the mini app tests lease their port so two runs at once never pick the same one. No change to the app.

### Upgrading

- **To keep offering the calendar, add `bundled:calendar` to `PLUGIN_CATALOGS`** before or with this upgrade: `PLUGIN_CATALOGS=bundled:calendar` where it was unset, or append it to the existing list (`bundled:calendar,file:/run/catalog.json`). If the instance pins `PLUGIN_CATALOG_HOSTS` or sets `PLUGIN_CATALOG_DENY_HOSTS`, its own host must be allowed, or it refuses to boot. Where the calendar should not be offered, do nothing, and remove `-bundled:calendar` when convenient (it no longer does anything). An installed calendar keeps running either way. Rolling back to v0.39.0 is safe: it offers the calendar by default again and reads `bundled:calendar` as before.
- Migration auth 7 deletes the sessions that have no sign-in method (only ones from before CB-124, or a password change of one). Those people are signed out and sign in again. The previous release runs on the result, so a start-first upgrade needs nothing else.
- The auth database gets migration 8 (`devices`, expand only): the `auth_device` table, a nullable `deviceId` on sessions, and `auth_workspace` with the workspace's random id. It runs at boot, with the usual backup first; the previous release runs on the result.
- The auth database gets migration 9 (`device sign-in requests`, expand only): the `auth_device_request` table. It runs at boot, with the usual backup first; the previous release runs on the result.
- The auth database gets migration 10 (`add a device`, expand only): the `auth_device_pairing` table. It runs at boot; the previous release runs on the result.
- The auth database gets migration 11 (`sign-in codes`, expand only): the `auth_device_code` table. It never stores the email asked for. It runs at boot; the previous release runs on the result.

## v0.39.0 (2026-11-13)

Service plugins install again, admins give code access with groups instead of an environment list, signed-in pages load faster in workspaces with many Spaces, operators can stop offering a bundled plugin without editing the catalog, and a page moved to another Space brings its link cards' images with it.

- Installing a service plugin works again: the socket proxy changes only the network list of the apps service, and a refused change says why
- Admins and groups they make may run code, managed under Settings → People → Groups (CB-376)
- Signed-in pages check Space access in a few queries, however many Spaces and socios there are (CB-374)
- `PLUGIN_CATALOGS` takes `-bundled:<id>` to stop offering a default plugin
- A moved page's link-card images, pictures and cover show for readers of the new Space, whoever moved it (CB-362)

### Breaking

- **Who may run code is a permission now, given by groups (CB-376).** Admins and operators may run code (coding sessions, and the coding gateways for models and Git) without being listed anywhere. Anyone else needs a group that gives **Run code**. `CODE_USERS` no longer decides it, and Settings → Access no longer has a **Code access** list: a save that sets `codeUsers` is refused with a pointer to People → Groups. With mock auth (local development) there are no groups: admins may run code and nobody else.

### New

- **Stop offering a default plugin.** `PLUGIN_CATALOGS` takes `-bundled:<id>` to stop offering a bundled plugin every instance offers by default, and keeps the rest of the catalog: `PLUGIN_CATALOGS=-bundled:calendar,file:/run/catalog.json` offers that file's plugins without the calendar. An unknown id refuses to boot, as `bundled:<id>` does, and so does an id both listed and excluded. An exclusion only takes offers away, so `PLUGIN_CATALOG_HOSTS` and `PLUGIN_CATALOG_DENY_HOSTS` do not apply to a value of only exclusions. It never uninstalls anything or deletes data: a plugin already installed stays installed and working, **Plugins → Installed** marks it "no longer in the catalog", and an admin can still disable or uninstall it there (uninstall keeps its data). Help: [Plugins](/docs/admin/plugins).
- **Groups under Settings → People (CB-376).** A new **Groups** tab lets admins create, rename and delete groups, choose what each gives (**Run code** is the only permission for now), and add and remove people. A person's page lists their groups and can take them out of one. Changes apply at once: removing someone from a group, deleting the group or taking **Run code** off it stops them at their next check. Groups are Better Auth's organization plugin with dynamic access control, in one hidden workspace organization; its own `/api/auth/organization/*` endpoints are not served, and groups change only through the admin routes under `/api/groups`.

### Fixed

- **Installing a service plugin works again.** v0.38.0 refused every service plugin install: the socket proxy hides the apps service's environment, secrets and configs from the runtime, and then refused the runtime's network attach because the spec it sent back lacked them. The proxy now compares an infra service update with the spec the runtime sees, refuses any update that carries environment, secrets or configs, requires the current `version`, and forwards the engine's full spec with only the task's network attachments changed, without the caller's registry credentials. The service-level network list may not change, so an attachment cannot be moved where Swarm ignores it. Had the old update gone through, it would have dropped the service's environment and secrets.
- **A refused plugin change says why.** A plugin install, enable or update that the apps runtime or the socket proxy refuses is now answered as a refusal (HTTP 409) with its reason, and an unavailable runtime as a 503 that says so. Both were a 502 before, which the browser could show as "Server returned an unreadable response." Other failures show a short message and leave the detail in the server log.
- **The socket proxy has a health check that works.** It inherited the apps runtime image's check of port 4330, which it does not serve. The plugin overlay now checks the proxy's allowed `/_ping` route.
- **Signed-in pages no longer stall on Space access (CB-374).** Each page asked two or three questions of the database for every Space, once for the sidebar and again for every socio, so a workspace with many Spaces and socios held the server for hundreds of milliseconds per page, and longer right after an update, when every open tab reloads. A page now reads the person's Space memberships and the private Spaces once and decides the rest in memory. Who can see and edit what is unchanged.
- **A moved page brings its link cards' images (CB-362).** Moving a page to another Space now copies the images on its link cards into that Space, as it already copied its pictures and cover, in the same step as the move. Readers who can see the new Space but not the old one see the cards' previews instead of broken ones, and the cards no longer point at the old Space's images. A socio's `move_space_page` now does the same as **Move to…**: it copies the page's pictures, link-card images and cover too.

### Upgrading

- To stop offering the calendar on an instance, add `-bundled:calendar` to its `PLUGIN_CATALOGS`. If the calendar is already installed there, an admin uninstalls it from **Plugins → Installed** when it should go; the setting alone leaves it running.
- If your stack gives `docker-socket-proxy` its own health check, point it at `http://127.0.0.1:2375/_ping` (as `deployment/portainer/plugins.overlay.yml` now does). Any other path, such as `/`, is refused and logged as a denial on every check.
- The auth database gets migration 6 (`groups`, expand only): the organization plugin's tables, the workspace organization, and a member row for every account. It runs at boot, with the usual backup first.
- `CODE_USERS` is deprecated and read for this release only. On the first boot, if it (as narrowed under Settings → Access) lists anyone, its non-admins are put in a group called **Code**, once; the log says how many. While it is set, the server logs a deprecation warning. Check the **Code** group under People → Groups, then remove `CODE_USERS` (and `DISPATCH_CODE_USERS`, if still there) from the stack env.

## v0.38.0 (2026-11-11)

Approval requests name the chat they were asked in, service plugins can be pinned to a node on a multi-node Swarm, and a starting app no longer stalls itself while its health check waits.

- Approval requests say which chat asked for them, so the mobile app marks exactly that chat
- Operators can pin service plugins to nodes, so a plugin's volume stays where its data is
- A booting app is no longer paused by its own health check

### New

- **Approval requests name their chat.** `ApprovalView` gets `threadId`: the chat the request was asked in, or null when no chat asked (an app, a schedule). It comes with every list, get, decide and undo, and with `GET /api/approvals`. The mobile app uses it to mark the right chat as needing your approval, even when one socio runs in two chats at once.
- **Pin service plugins to nodes.** New operator settings `APPS_RUNTIME_PLUGIN_CONSTRAINTS` (apps runtime) and `SOCKET_PROXY_PLUGIN_CONSTRAINTS` (socket proxy) take a comma-separated list of Swarm placement constraints, such as `node.hostname == node-1`. The runtime puts them on every plugin service it creates or updates. The proxy enforces its own copy: a plugin service must carry exactly that placement, or none when the list is empty. Unset keeps today's behavior.

### Fixed

- **The health check no longer stalls a booting app (CB-318).** The container health check captured the main thread's stack on any failed `/healthz`, including while a new task was still loading and refused the connection. Attaching the debugger to a booting process stalled it for 2.6 s and cost one public probe during the v0.37.0 upgrade. It now captures only when `/healthz` times out on a server that is listening.

### Upgrading

- On a multi-node Swarm, set `APPS_RUNTIME_PLUGIN_CONSTRAINTS` and `SOCKET_PROXY_PLUGIN_CONSTRAINTS` to the same list before installing a service plugin that has a volume. If only one of the two is set, plugin installs and updates are refused. Existing plugin services take the constraints on their next install or update.

## v0.37.0 (2026-11-10)

Datasets get fresh query statistics on demand and show their indexes on the Data page; transfers say when an app restart was skipped; release and CI builds survive a lost spot runner.

- Run ANALYZE on a dataset, and see each table's indexes on the Data page (CB-355)
- Transfers note when a moved app's restart was skipped (CB-360)
- Builds rerun automatically when a spot runner disappears

### New

- **Fresh query statistics and visible indexes on datasets (CB-355).** A dataset's owner, its apps and socios can run SQLite `ANALYZE` on the whole dataset or one table, so the query planner picks the right index once rows have grown. It is a declared operation, never SQL: new socio tool `data_analyze`, new data API routes `POST /api/data/datasets/:id/analyze` and `POST …/tables/:table/analyze` (operation `analyze`, tier `write`). A socio's or app's call counts toward the per-minute operation budget (the owner's own doesn't, like their other changes), and it needs no approval on a dataset shared with a Space, since it changes no rows. The Data page lists each table's indexes (name, columns, unique), read-only.

### Changed

- **A transfer says when it couldn't restart a moved app (CB-360).** When the apps runtime can't be reached while a person's work is handed over, the transfer result now notes it under Apps for each promoted app it moves ("restart skipped; the app picks up the new owner's token on its next start") instead of skipping the restart silently. The app's old data token still ends.

## v0.36.0 (2026-11-10)

Service plugins can own a workspace dataset and write to it on their own schedule, with atomic batches, and servers now accept phone pushes through Socio's push relay.

- Service plugins own workspace datasets, with short-lived data tokens
- Atomic batches of up to 32 statements in the data API
- Admin-set limits for plugin datasets
- Phone pushes through push.socio.sh are allowed by default

### New

- **Service plugins own workspace datasets.** A service plugin's manifest may declare `datasets` (at most 16, each a `name` and an optional `description`). Install and enable create them, or adopt the ones it already owns by name; disable and uninstall keep them, and only an admin deletes one. They are owned by `plugin:<id>`, the company's like a company socio's workspace datasets (`socio:<id>`), so a person's transfer or purge never touches them and no person's quota counts them. The plugin exchanges its identity token and proof at `POST /api/workload/data-token` for a 15-minute data token (purpose `plugin`) that reaches only its own declared datasets through the data API, writes as the plugin with no `x-cb-obo`, and ends when the plugin is disabled or uninstalled or its identity version retires. Admins see the datasets on the Data page with a **Plugin** badge and manage them as an owner does (browse, export, share with a Space, grant a socio, delete); members reach one through a Space share, socios through the usual grants. See docs/PLUGINS.md, Datasets.
- **Atomic batches in the data API.** `POST /api/data/datasets/:id/batch` runs up to 32 statements in one transaction, all or nothing: SQL that changes rows (`INSERT … SELECT` with `json_extract` included, `UPDATE`, `REPLACE`, and `DELETE` in a plugin's own datasets) or rows to insert or upsert. Every statement goes through the same write guard as a single write (no DDL, `PRAGMA`, `ATTACH`, transactions, recursive CTEs or the engine's own tables), keeps its own limits and counts against `DATA_STATEMENTS_PER_MINUTE`. A batch runs in the query runner's process and is stopped and rolled back if it passes `DATA_BATCH_TIMEOUT_MS` (30 s); its `504` says so, or that it committed as it was stopped (or that this isn't known), so the caller checks before retrying. Socios', jobs', apps' and plugins' tokens may send one where they may write (operation `batch`, tier `write`); a dataset shared with a Space is refused unless the token is a promoted app's or a plugin's own.
- **Limits for plugin datasets.** **Settings → General → Plugin datasets** sets the size of one plugin dataset (`DATA_PLUGIN_DATASET_MAX_MB`, 100) and the rows one query of it returns (`DATA_PLUGIN_QUERY_MAX_ROWS`, 500), apart from people's limits.

### Changed

- **Phone pushes through Socio's relay are allowed by default.** `DEFAULT_PUSH_HOSTS` now includes `push.socio.sh` and `push-staging.socio.sh` (exact names, no wildcard). A deployment that sets `PUSH_ENDPOINT_HOSTS` replaces the defaults, so it must list these hosts too for the mobile app's notifications to reach phones.

## v0.35.0 (2026-11-09)

Datasets can carry indexes, so apps and socios can make slow queries fast; a company socio's shared data can be promoted into an app's own dataset; handing over a person's work now restarts the apps it moves.

- Indexes on datasets, declared by owners, apps and socios (CB-355)
- Promote an app built on a company socio's shared data into its own dataset (CB-354)
- A busy chat's refusal has a stable code the apps understand (CB-357)
- Transfers restart moved apps with the new owner's access (CB-360)

### New

- **Indexes on datasets (CB-355).** Socios, apps and a dataset's owner can declare secondary indexes on a dataset's tables, so a query that looks rows up by another column than the key stops scanning the whole table and timing out. An index is a name, the table's columns in order and an optional `unique`, never SQL; the engine checks it against the schema and creates it, at most 10 per table, counted toward the dataset's quota. New socio tools `data_create_index` and `data_drop_index`; new data API routes `POST /api/data/datasets/:id/tables/:table/indexes` and `DELETE …/indexes/:name` (operations `createIndex` and `dropIndex`, tier `write`); `data_describe` and `GET /api/data/datasets/:id` list each table's `indexes`. Indexes live in the dataset file, so backups, the off-site copy, app promotion and transfers keep them.

### Changed

- **A busy chat's refusal has a stable code (CB-357).** A run sent to a conversation whose turn is still running, here or on another runtime, is refused before its run or message is stored, with `409 {"error": "Thread already running", "code": "thread_running"}` (the text is unchanged). The web app says the socio is still answering and shows the message as not sent; the native app's busy-thread rule reads the code. Clients should match `code`, never the text.

### Fixed

- **Promoting an app built on a company socio takes its data from the socio's shared dataset into a workspace dataset (CB-354).** A company socio's apps and chats use its shared dataset as scratch (CB-337), but the promotion wizard showed the promoting person's own scratch, usually empty, and a move acted on that. The wizard now shows the shared dataset and its tables, says everyone who uses the socio sees it, and says where the data goes. Move or share takes the app's tables (with their indexes) out of the shared dataset into a new workspace dataset: it lives in the company socio's area, not in the promoter's data space, so a transfer leaves it in place (CB-360) and the shared area's retention never deletes it. The shared area's audit records what left it and where. The socio then asks, on the promoter's approval card (always a person's decision, never bypassed or auto-approved), to keep writing to it; once approved it can, from chats and its computer. Deleting the app with the data it brought deletes the workspace dataset too, and the socio's access with it. Keep leaves the promoted app on the shared dataset, through a grant that survives a transfer.
- **People: handing over a person's work leaves no loose ends (CB-360).** A transfer now restarts the promoted apps it moves that are running, so they act for their new owner straight away instead of holding the old owner's data token until their next start; the transfer's result says which restarted. The permanent removal's dry run lists a person's scheduled tasks, socios, apps, jobs and conversations once, as what they still own and a transfer moves, not again as separate blockers. Settings → People reloads the list after a transfer started from its Deactivate dialog.

### Upgrading

- No new tables: indexes are stored in each dataset's own SQLite file.

## v0.34.0 (2026-11-08)

Mini apps now repair themselves, admins get a full People page for onboarding, offboarding and handing over a person's work, and admins hear about it when the continuous backup copy falls behind.

- Mini apps heal themselves from refused tokens, stopped processes and crash loops (CB-291)
- A People page per person, with transfer of everything they own and permanent removal for operators (CB-360)
- Admins are alerted when the continuous backup copy lags or its WAL grows (CB-315)
- Purging a socio also removes its computer

### New

- **A People page for admins (CB-360).** Settings → People lists everyone with role, state and last sign-in, with a Service accounts tab. Each person has a page at `/settings/people/:id` with their access, sign-in devices (sign out one), activity and what they own. Deactivating shows what stays theirs and can hand all of it, or chosen kinds, to someone else first; operators can remove a deactivated person for good after a dry run and typing their name. Revoked service keys can now be deleted.
- **Alerts when the continuous copy falls behind (CB-315).** Every minute Socio compares the Litestream replica's newest file and the database's WAL size against thresholds (5/30 minutes, 256 MB/1 GB by default; `LITESTREAM_*` variables or Settings → General → Continuous copy alerts). Admins get one notice per change of level, an hourly reminder while critical, and a notice on recovery; Operations → Health shows the level, and `/healthz` reports only `litestream: off|ok|warning|critical`.
- **Mini apps heal themselves (CB-291).** A data token the data API refuses (expired, revoked, or from before a restart) names its app: Socio renews it in the app's token file at once, so an app that reads it again on a 401 carries on without a restart. An app that keeps sending the dead token has its process replaced: the platform stops its tracked process group (or whatever of its identity still holds its port), waits for the port, and starts it with a live token, so a replacement no longer fails with EADDRINUSE. An app in a socio's computer that stops answering, and a workspace app the runtime gave up on, are restarted the same way. Repairs are bounded: six, 1, 2, 4, 8 and 16 minutes apart; then admins get one notice and the app waits for its owner's Start or a new version. Its data is never touched. The app's card shows its state (recovering, degraded, failed), its attempts and last recovery to its owner and admins, and Operations → Health lists the apps that aren't healthy and whether the once-a-minute check of workspace apps works.
- **Hand everything a person owns to someone else, and remove people for good from the web (server, CB-360).** Admins see what a person owns, by kind (`GET /api/accounts/:id/assets`), and move all of it or chosen kinds to another active person (`POST /api/accounts/:id/transfer`): apps, schedules, jobs and goals, personal socios, Space places, their data space (datasets, private scratch areas, files and media), conversations and memories (which arrive as proposals). Their sign-in, subscriptions, MCP logins, Telegram, preferences and notices stay theirs. Each transfer is one transaction, audited for both people. The deactivation preview lists everything that stays theirs. Operators remove a deactivated person who owns nothing any more, in person (`POST /api/accounts/:id/purge`): the purge's dry run, then their typed name and a step-up, with the purge's backup, checks and audit.
- **The purge removes a purged socio's computer too.** The computer supervisor gets `POST /computers/:id/destroy`, which removes a computer's container and its three volumes, and only its own. The purge's dry run lists the purged socios' computers, and after the commit the purge has the supervisor remove them (`purge --resume` finishes one that failed). Update the supervisor image with this release before purging socios that have computers: with an older one, a purge of socios refuses before deleting anything, unless `--keep-computers` leaves their computers.

### Upgrading

- One new table, `app_health`, created at boot (expand only).

## v0.33.2 (2026-11-08)

A maintenance release: a person renamed offline keeps the identity mini apps, plugins and coding workspaces know them by.

- Mini apps, plugins and coding workspaces keep seeing a renamed person as the same person (CB-338)

### Fixed

- **A renamed person stays the same person to apps and plugins (CB-338).** `backup rename-user` keeps the id that the opaque person ids, actor envelopes and coding volume keys are derived from (a new `person_seeds` table), so per-person state in mini apps and plugins stays theirs. An id a rename retired is never passed on to someone who is given it later.

### Upgrading

- One new table, `person_seeds`, created at boot (expand only).

## v0.33.1 (2026-11-08)

A maintenance release: operators can remove test records for good and rename a user id offline, a missing dataset file is reported instead of looking empty, and computers started under an older key recover by themselves.

- A missing dataset file is reported as missing, never shown as an empty dataset (CB-340)
- Computers started under an older computer key restart with the current one on their own (CB-331)
- A company socio sees its shared dataset as its scratch in chat too (CB-337)
- Operators can purge test records and rename a user id from the command line (CB-338)

### New

- **Rename a user id offline (CB-338).** `backup rename-user <old> <new>` (in the container: `node dist/server/server/backup/backup-cli.js rename-user …`) renames a person's id in every table, key and JSON value that holds it, and moves their data space folder. It runs only while the app is stopped, is a dry run unless given `--apply`, and `--leftovers <id>` lists anything that still names the old id.

- **Operators can purge test records for good.** `purge` (in the container: `node dist/server/server/purge/purge-cli.js`) removes listed people, socios, Spaces, pages, datasets, apps, jobs, rooms and conversations with everything that belongs to them, including sign-in accounts, sessions, memberships, grants, messages, dataset files and stored objects. A dry run is the default and prints the rows, files and bytes that would go, and the history that stays. It refuses protected ids, active operators and admins, schedules, and anything under a listed record that the list doesn't name or cascade to. `--apply` backs up first. See SETUP.md, "Purge test records".

### Changed

- **The scripts no longer sign in as `alice` by default.** On a local mock-auth server, `exit-test`, `ui-smoke`, `wait-idle`, `learning-live` and `performance-smoke` sign in as the first configured admin and member, or as `--admin-user` and `--member-user`.

### Fixed

- **A missing dataset file is an error, not an empty dataset (CB-340).** Reading, writing, querying or copying a registered dataset whose file is gone now fails with "dataset file missing" instead of silently creating an empty file, and `/healthz` and the Operations page report how many are missing.

- **A company socio sees its shared dataset as its scratch in chat too (CB-337).** In chat, a company socio's scratch now resolves to its shared dataset, as it already did in jobs and on its computer, so what its jobs wrote shows up in conversation. Page dataset views accept it for the same people who can see it.

- **Computers started under an older computer key recover on their own (CB-331).** A computer that refuses the app's credential is restarted once with the current key, keeping its volumes, and the call is retried. Attempts are limited and audited.

- **No more "Migration … changed after it was applied" at start.** v0.30.0's formatting pass reformatted ten applied migrations (core 1, workspace 1 and 19, pages 1, 5 and 7, computers 1, runs 1 and 3, chat 2) without changing what they do, so every server that ran them before v0.30.0 logged a warning per migration at each start. Each now lists the checksum those servers recorded. The build now fails when a released migration changes (`src/server/modules/released-migrations.json`), and `pnpm release` records each release's migrations.

## v0.33.0 (2026-11-07)

Spaces get a knowledge graph, chats suggest their own names, a socio can edit its own SOUL, and admins decide who can create Spaces. Under the hood the server now runs on Effect 4, and the first pieces of a native mobile app have landed.

- Knowledge graph for Space pages: tags, typed links across Spaces and where each link came from (CB-328)
- Chats suggest a name that fits what they are about, to accept, reject or change inline (CB-292)
- A socio can edit its own SOUL (CB-330)
- Admins choose whether members can create Spaces, and the Releases page loads as you scroll
- On a phone, the header shows the title, one status indicator and one menu for everything else

### New

- **Append to a page from a connected agent.** `append_page` adds Markdown to the end of a page for a person who granted `pages:write`. Create and update already went through the pages service; writes now use the same Space access check as the page routes and the same “a person may edit” check as moving a page, and Markdown is stored the way the editor saves it. A connection that only has `pages:read` cannot write, and approving the connection again is how it gains `pages:write`.

- **Knowledge graph for Space pages (CB-328).** Pages now carry tags and typed links that can point across Spaces, with source attribution recorded for each link. A socio can unfurl a linked graph recursively, and delete a Space page through a socio tool. New `page_tags` and `page_links` tables (additive migration); the page library and snapshots account for the new columns.

- **Chat name suggestions (CB-292).** An unnamed chat, or one whose content has drifted from its name, gets a content-based suggestion. A reviewer accepts, rejects or customizes it inline; a reject cools down re-suggestions for K messages so a settled name isn't re-litigated. One pending suggestion per chat at a time. New `chat_name_suggestions` table (additive migration).

- **A socio can edit its own SOUL (CB-330).** A socio is allowed to edit its own SOUL, where before only an admin could.

- **Homepage release cards capped at five (CB-333).** The What's-new cards on the homepage cap at five and show a see-all link, so a long release history no longer pushes the page.

- **Browser tab title follows the page (CB-305).** The tab title is now the page title followed by the app title, instead of a static app title.

- **The mobile sidebar toggle responds promptly (CB-332).** The toggle no longer waits or double-fires on a double-tap.

- **Admins decide who can create Spaces.** A new **Spaces** card in Settings, General has the switch "Members can create Spaces". It is on by default, so nothing changes until an admin turns it off. With it off, only admins and operators can create a Space, from the sidebar or through a socio's `create_space`, and the sidebar shows the control only to people the server allows.

- **The phone header fits the title.** Below the tablet width, every page's header shows the title, one status indicator and one menu ("More options") that holds search, Ask a socio, Report issue, pause and resume, the computer, the chat or room menu, and the Help items. The desktop header is unchanged.

- **The native mobile app has started (apps/mobile).** A new workspace member holds the approved plan's first building blocks: the app shell and root gate, the theme and primitives generated from the web colors, the local store, the network layer, workspace address checks, staged sign-in, the shell snapshot sync engine and a minimum-version gate. It is not shipped to anyone yet, and the server and web images do not include it.

### Changed

- **Learning's Analyze now is hidden behind a flag, off by default.** It has never worked, so the button no longer shows and `POST /api/learning/containers/:id/analyze` answers 404 while the new flag `learning-analyze-now` is off. This hides it; it doesn't fix it. The daily analysis and the 15-conversation threshold run as before, and a running analysis can still be canceled. An admin can turn it back on under **Settings → Features** (or `FEATURE_FLAGS=learning-analyze-now=on`), which brings the old behavior back unchanged.

- **DomainsService is built from ModuleContext, not the Platform constructor (CB-314).** The server's domain wiring no longer hangs off a single Platform constructor; each domain builds from its ModuleContext. Internal refactor; no behavior change for users.

- **Client split into modules (CB-317).** Coding components move into a `coding/` module, and the Page and ReviewedPage types move to a shared page-library. Internal refactor; no behavior change.

- **The server runs on Effect 4.** The server's wiring moved from one large `Platform` object onto Effect 4 (pinned to 4.0.5): each feature provides its services as layers, the composition root builds them into one graph, and a single `ManagedRuntime` in `main.ts` runs it. The `Platform` class and its compatibility shims are gone, and a guard fails the build on new cross-feature cycles, on `Effect.run*` outside the composition root, and on any second `ManagedRuntime`. Internal change; no behavior change is intended for users.

- **The code is split into packages.** Shared code is `@socio/shared`, the React client is `@socio/client`, and the lowest server layer is `@socio/foundation` and `@socio/data`. Builds and tests run through a cached Turborepo task graph, in CI too.

- **Database migrations run in one boot step.** Migrations no longer run from constructors; the server migrates once at startup before anything opens the database. No behavior change for a running server.

- **Image builds move to GitHub Actions on tag push (release-images.yml).** Socio images are now built off-host on tag push and published to `ghcr.io/cbnsndwch/<generic-name>` as multi-platform manifest lists (amd64 now), retiring the local-build, push-nothing model. The runtime composes pin the index digest. See `.github/workflows/release-images.yml`.

### Fixed

- **The Releases page loads as you scroll.** It loads ten releases at a time instead of all of them at once, with a Load more button for the keyboard and Try again when a page fails. A link to one release still opens it.

- **The socio-coding image builds again.** Its build context now includes `packages/`, and the install stages copy `pnpm-workspace.yaml`.

- **The Grok Build stage assertions are scoped (CB-326).** The coding-sandbox test's Grok Build assertions are scoped to the grok-build and final stages, which CB-326's session-host image stages had broken.

- **The model-free UI smoke runs in CI (CB-316).** A built server with mock auth and a scripted fake model runs the no-model smoke scenarios in CI, failing the run on any smoke failure.

### Upgrading

- **Connected agents that should edit pages need `pages:write`.** Existing grants keep the scopes they were approved with, and refreshing a token does not add any. The client has to request `pages:write` and the person has to approve that connection again. No migration.

- **Two additive migrations.** `chat_name_suggestions` (CB-292) and `page_tags`/`page_links` (CB-328) are new tables; both are expand-only and safe to apply on startup. Existing rows are unchanged.

- **Images come from GHCR.** From this release, deployments pull `ghcr.io/cbnsndwch/company-brain:vX.Y.Z@sha256:<index-digest>` (and `-apps`, `-coding-git`, `socio-coding`, `-supervisor`) instead of locally-built images. The first deployment to switch over repoints its compose to the published index digests.

## v0.32.0 (2026-11-02)

A coding session can run its agent through a session host that streams its work back live, and the coding image now carries that host. It stays dark behind `CODING_HOST_MODE` (off by default).

- The coding session-host loop, with live transcript and steer/rollback/fork (CB-326, dark)
- The session-host entry baked into the `socio-coding` image (CB-326)
- Faster, CPU-limited image builds with BuildKit cache mounts (CB-330, CB-331)

### New

- **The coding session-host loop (CB-326, dark).** A coding session can run its agent through a session host — a process in the sandbox that drives the agent (Codex, today) over `codex app-server`, streams its thread events back to Socio, and lets the person watch it work live, approve its requests, steer, interrupt, roll back to a turn, or fork from one. The session card shows a live transcript of the agent's steps with Interrupt, Steer, Roll back and Fork controls; approvals stay as Socio's approval cards. The person and admins can view the session's logged gateway exchanges (every model request and response, metadata and content hashes) and export them as JSON Lines. A host-backed session keeps its sandbox for up to 4 hours while idle (the host stops at 30 min idle and resumes on the next prompt). Dark behind `CODING_HOST_MODE` (off by default); the one-shot CLI exec path stays the live one until the host is on at release.

### Upgrading

- **The session-host entry needs the coding image (CB-326).** `CODING_HOST_MODE` is off by default, so nothing changes until the operator turns it on. This release bakes the session-host entry into the `socio-coding` image and swaps the supervisor's `HOST_PLACEHOLDER` for the real argv (`node --import /usr/local/lib/socio/node_modules/tsx/dist/loader.mjs /usr/local/lib/socio/session-host.js <sessionId> <kind> [model]`), so an operator can turn the host on by setting `CODING_HOST_MODE=1` and rebuilding the sandbox image. The host covers Codex only today; the other coding agents (Claude Code, Gemini CLI, Grok Build) keep the one-shot path. No database migration to run (the `coding_thread_events` and `gateway_exchanges` tables are expand-only and dark).

## v0.31.0 (2026-11-02)

Connected agents can now create, edit and delete pages in Socio, the same way they already manage issues.

- Create, edit and delete pages through the agent MCP server

### New

- **Create, edit and delete pages through the agent MCP server.** Connected agents (Claude Code, Cursor, …) granted the `pages:write` scope can now create, edit and delete pages in any Space the person they act for can read — the same way they already manage issues. Edits are revision-guarded (`expectedRevision`) so two agents don't clobber each other; deletes follow the same rule as the web (the creator or an admin). Everything is recorded as the person's, as with all agent tools. A self-hosted-model research agent can now keep its notes in Socio pages.

## v0.30.0 (2026-11-01)

Long scheduled conversations no longer stall the server, pages can have covers, and admins can check their recovery keys. Unused parts (dispatch and the standalone browser) are gone, and a deployment can share a swarm with another.

- Scheduled turns on long threads no longer restart the server (CB-318)
- Page covers, from your uploads or the Space's images (CB-308)
- Recovery keys you can verify, and a re-seal of old data (CB-322)
- Dispatch and the standalone browser are removed (CB-325, CB-319)
- Deployment-prefixed names for a shared swarm (CB-327)

### Breaking

- **The standalone browser service is retired (CB-319).** `WEB_SEARCH_PROVIDER=browser` now stops startup with a message: use `parallel`, `searxng` or `disabled`; socios read rendered pages with their computer's browser. `BROWSER_URL` and `BROWSER_SECRET` are no longer read.
- **Dispatch is removed (CB-325).** Sending issues to coding agents (Claude, Codex, the socio executor) from the board, its runs and its settings are gone, with the `dispatch` worker, its `egress` proxy and the dispatch gateway overlay. Coding sessions are the one coding-agent feature. The GitHub App connection stays, now under Settings → General → GitHub App.

### New

- **Page covers (CB-308).** Editors add a cover to a page from their uploads or from images already in the Space, change it or remove it (with Undo). The library shows covers on its cards once a Space has any.
- **Secrets for workspace apps (Socio Secrets, phase 1).** Admins set API keys and other secrets for promoted apps in Settings → Secrets: write-only, versioned with an overlap window when replaced, granted per app (or owned by one app), sealed with the data key and audited on every change and read. Apps declare `secrets` in their manifest and read them with their data token (`GET /api/workload/secrets/:name`, or the SDK's `secrets.get`, `require` and `onRotate`); an app missing a required one shows "Needs setup". Socios and development apps get none yet (plugins: phase 2, below).
- **Secrets for plugins, and an identity per plugin (Socio Secrets, phase 2).** Each plugin service has its own identity token, minted by Socio and delivered by the apps runtime (on Swarm, a secret it creates through the socket proxy and replaces on every provision), so a call or a secret read is attributed to exactly one plugin. Plugin manifests declare `secrets` like apps'; Settings → Secrets lists plugins with the same needs-setup, grant and set-its-own actions; plugins read with `socio.secrets` unchanged. Admins can rotate a plugin's identity (`POST /api/plugins/:id/identity`).
- **A secret's history, read flags and a rotate button (Socio Secrets, phase 4).** On Settings → Secrets, **History** on a secret shows its versions, each app's or plugin's reads (first, last, how many, refused) and its events page by page, with an app's or plugin's first read as an event of its own; names only, never a value. Three conservative rules flag unusual reads for admins (a read rate far above the workload's own baseline, repeated reads after a revoke, a plugin using a stale identity), listed under **Unusual reads** with why each fired and sent once to every admin as a notice; dismissing keeps the record. Each enabled plugin has a **Rotate identity** button.
- **Recovery keys you can check (CB-322).** Service setup shows the data keys' ids (fingerprints, never the keys) and how many stored values are still sealed under the key from `SESSION_SECRET`, per kind, with **Re-seal under the data key** to move them now; `/healthz` adds `dataKeyId`, `dataKeyPreviousId` and `legacySealed`. `key-id-cli` prints a key's id offline from stdin, to check an escrowed copy. **Verify a recovery key** (and `backup-cli verify-key`) restores the latest point and opens a sample of every kind of sealed data with a key supplied from escrow, reporting each kind; the key is never stored, logged or echoed.
- **A warning when the server falls behind (CB-323).** The Updates card warns, and operators get one notice per newer release, when the newest release came out more than `UPDATES_STALE_DAYS` (90, changeable on the card; `0` turns it off) after the running one, and right away when a newer release's summary is marked `(security)`. It is only a warning: nothing updates on its own.
- **Operations sees the whole deployment (CB-321).** Health adds **Deployment services**: CPU and memory of every running container of the deployment's stacks, plugin services and socios' computers, as totals against the sum of memory limits and the node, and per service against its limit, with restarts and a "no limit" flag, kept with the resource samples' retention. It's read through the read-only disk usage proxy (a new numbers-only `GET /deployment/stats`: label-filtered container lists and per-container stats, never inspect, logs or exec). The host-wide panel is now labelled as such. Without `COMPUTER_DISK_USAGE_URL`, or when the read fails, the dashboard says the deployment metrics are unavailable and shows what it has.
- **Codex and Claude Code for coding sessions (CB-326).** A socio can start a coding session with Codex or Claude Code instead of OpenCode (`coding_start`'s `harness`; OpenCode stays the default). All three reach models only through Socio's model gateway with the session's own credential, never a vendor sign-in, so listed models, budgets and limits apply; the sandbox's network is unchanged. The card names the agent and says it runs on Socio's gateway. Claude Code can't run on a person's own plan. Settings → Coding → Coding agents lists each agent with its route, its switch (`CODING_HARNESSES_DISABLED`) and its terms record. The gateway now serves the Messages API to coding sessions (`/v1/messages`), for Claude Code.
- **Gemini CLI and Grok Build for coding sessions (CB-326).** Two more coding agents, `gemini-cli` (Gemini CLI) and `grok` (Grok Build, xAI's official coding agent), on Socio's model gateway like the others: no Google or xAI sign-in, the session's own credential, listed models, budgets and limits, and no change to the sandbox's network. For Gemini CLI the gateway now serves the Gemini API's `generateContent` and `streamGenerateContent` to coding sessions (function declarations only; Google Search, code execution, URL context and stored files are refused); Grok Build uses the Responses API, as it does against xAI. Neither can run on a person's own plan. Both are in Settings → Coding → Coding agents with their terms records (not checked yet) and can be turned off with `CODING_HARNESSES_DISABLED`.

### Changed

- **Coding agents' pins follow the owner's decisions (CB-326).** Claude Code follows npm's `stable` channel (2.1.309) instead of `latest`. Grok Build is compiled from its Apache-2.0 source at a pinned commit in the coding sandbox image instead of downloaded as xAI's unchecked binary, and runs on the gateway's Responses API, the one it uses with xAI's own models.
- **The updater deploys through a platform port (CB-323).** Deploy a tag, wait until healthy, roll back: Portainer is its adapter, chosen by `UPDATER_PLATFORM=portainer` (the default and only value so far). Existing updater settings and its Portainer key work unchanged. The updater supports Docker Swarm only for now: Portainer today, other platforms later, no Kubernetes.
- **Analytics runs as its own service (CB-320).** `deployment/portainer/analytics.overlay.yml` is the stack's analytics service and the default for every stack, so DuckDB can't take CPU or memory from the app. `OPS_ANALYTICS_MODE=child` stays for development.
- **Names for a shared swarm (CB-327).** `PLUGIN_NAME_PREFIX` (apps runtime and socket proxy, `socio-plugin` by default) prefixes every plugin service, network and volume; `PLUGIN_SERVICE_TOKEN_SECRET` and `APP_BROWSER_SECRET_SWARM_NAME` name those Swarm secrets. Defaults are unchanged.
- **The code style changed (formatting stage 1):** 4 spaces, 120 columns, sorted import groups. Rebase open branches once, then run `pnpm run format`.

### Fixed

- **Scheduled turns on long threads no longer stall the server (CB-318).** Rebuilding a thread's messages replayed its whole history on the main thread, copying the conversation after every event; on one deployment that blocked the server for over 100 s twice an hour, and the healthcheck restarted it. Replays now run in a worker thread, and each thread's last result is kept, so the next turn replays only what was added. `SOCIO_REPLAY=inline` keeps the old in-process replay (the tests use it).
- **Operations health agrees across daylight saving changes (CB-324).** The memory reader and the analytics store bucketed the repeated or skipped hour differently.
- **A release commit keeps `package.json` formatted** (4 spaces), so `pnpm run check` passes after `release`.

### Upgrading

- **To use Codex or Claude Code (CB-326),** rebuild the coding sandbox image (`node scripts/build-images.mjs --only socio-coding`, which now also pins Codex 0.166.0 and Claude Code 2.1.309, npm's `stable` channel, from `deployment/coding/codex.pin` and `claude-code.pin`), set `CODING_SANDBOX_IMAGE` to the new image ID, and rebuild the supervisor image (it builds their commands). Run the live checks in deployment/coding/README.md first. Until then, sessions with them fail at their first prompt; OpenCode sessions are unaffected. Each agent needs a listed model whose backend speaks its API: Responses for Codex, Messages for Claude Code.
- **To use Gemini CLI or Grok Build (CB-326),** rebuild the coding sandbox image, which now also pins Gemini CLI 0.66.0 (`deployment/coding/gemini-cli.pin`, from npm) and builds Grok Build 1.0.45 from its Apache-2.0 source at the commit `grok.pin` names (a multi-stage Rust build that takes a while and several GB of memory on the build node; nothing comes from `x.ai`), set `CODING_SANDBOX_IMAGE` to the new image ID, and rebuild the supervisor image. Run their live checks in deployment/coding/README.md first. Gemini CLI needs a listed model whose backend speaks the Gemini API (its base URL ending in `/v1beta` for Google's); Grok Build one whose backend speaks the Responses API (xAI's does).
- **Rename the settings dispatch left behind (CB-325).** `DISPATCH_CODE_USERS` is now `CODE_USERS`, and `DISPATCH_GITHUB_APP_ID`, `DISPATCH_GITHUB_APP_PRIVATE_KEY` (and `_FILE`), `DISPATCH_GITHUB_INSTALLATION_ID` and `DISPATCH_GITHUB_REPO` are now `GITHUB_*`. For this release the old names are still read when the new ones are unset, with a one-line deprecation warning at start; the next release drops them. `DISPATCH_GITHUB_BASE` and the other `DISPATCH_*`, `CLAUDE_*` and `CODEX_*` settings are no longer read.
- **Deployment metrics (CB-321).** Rebuild the supervisor image (`--only supervisor`, which carries `disk-usage-proxy.mjs`), then update `company-brain-computers`: `disk-usage` gains `SOCIO_STACKS` (default `company-brain,company-brain-computers,company-brain-updater`; a deployment with other stack names must set it), `PLUGIN_NAME_PREFIX` (match the plugins overlay) and `DISK_USAGE_NODE`. The app's service now has a limit, `APP_CPUS` (2) and `APP_MEMORY` (3G). Plugin tasks carry their labels on the container once the apps runtime writes their services again. No migration: the samples use the existing table.
- **Plugin identities (Socio Secrets, phase 2).** Rebuild and update `app` and `apps` together (the image that runs `docker-socket-proxy` too). Nothing to create: at start, Socio gives every enabled plugin service its own identity and updates its service. `PLUGIN_SERVICE_TOKEN` is deprecated (read this release with a warning, never for secret reads), `PLUGIN_SERVICE_TOKEN_SECRET` is no longer read, and a manifest's `service.secrets` still mounts with a warning; `SOCKET_PROXY_SECRET_NAMES`/`APPS_RUNTIME_SECRET_NAMES` default to empty. Keep rendering `plugin_service_token` on `app` this release; the next one stops reading it, and then the IaC side drops it (handoff `2026-11-01-socio-to-iac-plugin-identities.md`). A `file:` catalog plugin moves its `service.secrets` to declared `secrets` and reads `SOCIO_IDENTITY_FILE` (docs/SETUP.md, Secrets for workspace apps and plugins).
- **Secret history and read flags (Socio Secrets, phase 4).** Two expand-only migrations run on their own at start: workspace 20 indexes the audit by kind and time, and workspace-secrets 2 adds `workspace_secret_flags`. Nothing to configure.
- **Remove what the stack no longer names (CB-325)**, once this release is deployed: the `company-brain-dispatch` volume and images, and the `company_brain_dispatch_token`, `company_brain_anthropic_api_key`, `company_brain_claude_oauth_token` and `company_brain_codex_api_key` secrets (deployment/portainer/README.md). No migration: the dispatch tables stay, unread, until a later release drops them; the GitHub App's saved connection is kept.

## v0.29.0 (2026-10-31)

A calmer, more readable interface across Home, the board, Spaces, Runs and Settings; settings that save as you change them; and a fix for the stalls that made the server restart every half hour.

- A refreshed interface: one Help menu, a graphite dark theme, Home with your socios' state, and quieter board cards with colored priority (CB-308)
- Settings save as you change them, with Undo (CB-308)
- Long scheduled turns no longer freeze the server; stalls are now logged with what blocked them (CB-318)
- Socios' computers reach only the data API, and only the proxy may set the client address (CB-309)

### New

- **Settings save as you change them (CB-308).** Workspace, Coding, Branding, Transcription, Calls and dispatch settings no longer have Save buttons. Each card shows Saving…, then Saved, and a toast offers Undo; number and text fields save when you leave them. Settings with side effects say what happened in the toast. Keys save on Enter or when you leave the field, and are never shown again or offered for Undo. Adding a repository or a model, turning on push, and clearing or replacing a key stay explicit actions.
- **Main-thread stalls are logged, with what blocked them (CB-318).** Any stall over a second writes a log line with its length and the work running. The shutdown log says which signal stopped the app, after how long, and the last stall. When the healthcheck fails, it captures the blocked thread's JavaScript stack to `/data/reports` (at most one every ten minutes, the newest five kept), so the next freeze names its function.

### Changed

- **A refreshed interface (CB-308).** From the CB-307 design review:
    - The shell has one Help menu (Help and guides, What's new, Keyboard shortcuts, Theme), the version and a connection dot in the account row, a one-row passkey nudge, and Pause as a text button. The getting-started guide opens from Help.
    - Home leads with a Home title and real counts, socio cards with each socio's state, and the apps and At a glance as single cards with their colored module tiles.
    - The board has a quieter filter row (won't fix moved into the Status menu), status rings and counts on columns, cards with a colored priority pill for every level, and a violet dispatch bar. An issue opens with its ID, status and votes on one line.
    - Space libraries drop the generic page icon and no longer repeat a page's title in its excerpt.
    - Runs show one date format, status as a dot and a word, the trace as a row that expands, and one token format.
    - A socio's home with nothing going on is one line instead of empty panels.
    - The dark theme moves to a graphite ramp; section labels are in sentence case and titles are lighter.
- **Agent turns no longer copy the whole conversation on every streamed event (CB-318).** A long thread's scheduled turn spent over a minute of the server's time on these copies, long enough to fail the healthcheck and get the app replaced every 30 minutes. Server-side turns now pass events straight to the runner.
- **Faster tooling (CB-311).** Linting and formatting moved from ESLint and Prettier to oxlint and oxfmt, and type checking to TypeScript 7.1 (native). `pnpm run check` runs all three in parallel in about 7 seconds, down from over two minutes. See `docs/TOOLING.md`.
- **Licensing and attribution are cbnsndwch LLC's (CB-312),** with OpenDots credited in `LICENSE` and `THIRD_PARTY_NOTICES`, both of which now ship in every image.

### Fixed

- **Socios' computers reach only the data API, and only the proxy may set the client address (CB-309).** With `COMPUTERS_SUBNET` set, requests from the computers network reach only the data API, health and actor routes. With `TRUSTED_PROXY_SUBNETS` set, `X-Forwarded-For` counts only from the proxy's network, so the address that sign-in rate limits count can't be spoofed from elsewhere. Both are optional: unset, the app behaves as before and logs a warning.

### Upgrading

- Set `COMPUTERS_SUBNET` and `TRUSTED_PROXY_SUBNETS` per deployment (`docker network inspect`; see `deployment/portainer/company-brain.env.example`).
- The app's healthcheck is now `node dist/server/server/healthcheck.js` (Dockerfile and `company-brain.yml`), and the image sets `NODE_OPTIONS=--inspect-port=127.0.0.1:9339`. The inspector listens only while a failed check captures a stack, on the container's loopback.

## v0.28.1 (2026-10-30)

Capability requests now link to the issue they file, so an inline card renders in chat and rooms.

- request_capability relays an issue link, so the inline card renders in chat and rooms (CB-306)

### Fixed

- **Capability requests now link to the issue they file, so an inline card renders in chat and rooms (CB-306).** `request_capability` relayed the filed item as plain `CB-N` text, but the inline issue card only renders for issue links — so a user filing a request in a chat or room saw no card, just literal text. The tool result now emits a Markdown link (`[CB-N](/issues/CB-N)`) in its filed, merged, and already-requested messages, so the socio relays a link and the card appears in any chat or room (the same path direct chats already used for explicit links).

## v0.28.0 (2026-10-30)

Voice can start a new chat, a Space finding can become a follow-up, and each Space gets a change radar.

- Voice or a voice call as the very first message of a new chat (CB-302)
- Turn a Space page into a board issue, schedule, or goal with a citation back to the source (CB-281)
- A Space Radar tab showing recent changes, open decisions, and stale pages (CB-282)

### New

- **Voice as the first message of a new chat (CB-302).** A new chat's composer now offers the same voice-call button a running chat has, gated on the same setup flags. Tapping it creates the conversation and starts the call on it, so your spoken turn is the first message — no placeholder text needed first. Dictation into the prompt was already available as a first message (CB-266); this adds a voice call. Rooms (CB-205) keep their own composer path and are a follow-up.
- **Create a follow-up from a Space finding (CB-281).** A useful page in a Space can now be turned into a board issue, a recurring schedule, or a goal from the page's ⋯ menu. "Create follow-up" opens a review dialog prefilled with the page's title and an excerpt, plus a citation link back to the page (`From [Title](/spaces/…/pages/…)`), so the destination carries its source. Edit the fields, pick a destination and confirm — nothing is created until you do. Issues file into triage through the existing report flow; schedules bind to the page's conversation through the existing task flow; goals ask the page's specialist to set one, reusing the existing goal-set approval. Destinations are gated by what the page can reach: a specialist in the Space for schedules and goals, inference set up for schedules, and any signed-in person for issues.
- **Space change radar (CB-282).** A new Radar tab on each Space shows a project change radar over its existing pages: recent changes (newest first, with a kept-revision count), open decisions/experiments flagged by simple title/content markers (todo, decision, experiment, tbd, unresolved…), and potentially stale pages older than the Space's activity threshold. Every entry links to its page with a clear timestamp. The view is opt-in (`/spaces/:id/radar`), read-gated the same way pages are, and supports a subtree scope (`?root=<pageId>`). Dismissals ("not stale" / "resolved") are client-only for the session — nothing is written.

## v0.27.0 (2026-10-30)

A faster, lighter iOS PWA, a new way for socios to edit board items, and the workspace brand now reaches the favicon in the initial page.

- iOS PWA startup is leaner, with a built-in performance recorder in Settings (CB-299)
- Socios can edit the title and description of Improvements board items (CB-286)
- The workspace brand favicon is now in the server-rendered HTML, not only after hydration (CB-300)

### New

- **Socios can edit Improvements board items (CB-286).** A socio acting for a person may edit the title and/or description of an item: members edit their own items while they are in triage, and admins edit any item. The edit is attributed to the person through the same dot-action records as filing, commenting and voting.
- **A built-in browser performance recorder (CB-299).** Settings → Account → Performance offers an opt-in, tab-local recording across SPA navigation: request and resource timing with compressed/decoded sizes, server processing time, navigation duration, slow interactions, and a frame-gap fallback for Safari. It runs for up to ten minutes, keeps the latest 500 entries, exports a diagnostics JSON without credentials, query strings or content bodies, and clears on sign-out. Reload resumes the remaining consent window and starts a fresh sample.
- **Leaner iOS PWA startup (CB-299).** The chat framework is no longer loaded globally before sign-in: CopilotKit moves into the lazy chat runtime, so its SDK doesn't load on pages that never open a chat. Only the selected mascot's artwork loads, animations cap at 30 updates/sec, and the four static characters skip animation loops entirely. Chat Markdown is memoized so unrelated renders don't repeat parsing. Initial bundle size and main-thread work on a cold, signed-out page are materially reduced.

### Fixed

- **The workspace brand favicon now ships in the server-rendered HTML (CB-300).** v0.26.1 set the tab title and favicon only after hydration, so the built-in `/favicon.svg` still served on first paint and reload. The favicon is now emitted by route `meta` — the shell renders the workspace brand logo, and the built-in is the fallback for the docs frame and error pages — so the correct icon appears in the initial HTML regardless of logo type (SVG, PNG, JPEG, WebP path or uploaded data URL).

## v0.26.2 (2026-10-30)

A quick fix for the intermittent multi-second "Sending to X" delay.

- Chat turns start faster by running pre-turn extension hooks in parallel (CB-301)

### Fixed

- **Chat turns no longer block serially on extension hooks before the model starts (CB-301).** `pageContext`, `news`, and `turnNote` now run concurrently, so one slow hook cannot keep the client waiting in the "Sending to X" state. If the stall persists, deeper timings around inference resolution will come next.

## v0.26.1 (2026-10-30)

A small polish release: the workspace brand now shows in the browser tab, and an audit test no longer flakes on a random UUID.

- Workspace logo and name now set the tab title and favicon (CB-300)
- Web-reads audit test ignores the random UUID id when checking for leaked secrets (CB-296)

### Fixed

- **Changing instance branding now updates the browser tab title and favicon (CB-300).** The workspace logo and name already updated the sidebar and sign-in screen; they now also set `document.title` and the favicon link so the tab reflects the current brand after a reload or a settings change.
- **Web-reads audit test no longer flakes when a UUID contains `abc` (CB-296).** The leak check now ignores the random `id` field and guards only deterministic/redacted fields, so UUID entropy cannot trip the assertion.

## v0.26.0 (2026-10-30)

Rooms now show the work a socio does in a turn — its thinking and tool calls — the same way a private chat does, while keeping every other member's view private. Inviting and mentioning people in a room got faster too: an `/invite` slash command and socio-aware @mention autocomplete join the composer.

- Room transcripts show per-round thinking traces and tool calls, with the actor's own view private to them (CB-283)
- `/invite` in the room composer invites people without leaving the conversation (CB-285)
- @mention autocomplete in rooms now includes active socios alongside people, routing a mention to the named socio (CB-284)

### New

- Rooms show each socio turn's thinking traces and tool calls in the transcript, with the same privacy the live stream keeps: the acting person sees their own reasoning and results, other members get reasoning emptied and tool results as a withheld note (CB-283)
- A `/invite` slash command in the room composer invites people or socios as admins do in Members, with the room's existing authorization (CB-285)
- The room composer's @mention autocomplete now includes active socios alongside people, each labeled by kind; picking a socio inserts @Name and routes the message to it (CB-284)

## v0.25.6 (2026-10-29)

A small polish release for Rooms avatars and the room header.

- Room headers now show every active socio and make the global Pause scope clear (CB-293)
- Flake and Iggy avatars no longer carry conflicting baked-in backgrounds (CB-295)

### Changed

- Recovered the stranded `cb110-w3-apps` branch: the CB-110 apps bounded-context repositories (apps, sessions, grants, versions and attempts) it carried were already on main via the sibling `cb110-w3-pages-data-apps` merge, and have since been evolved by CB-232 (socio-actor access). The merge records the recovered branch; no migration, no visible change. (CB-110)
- Recovered the stranded `feat/cb250-custom-mcp` branch: its seven commits (personal external MCP connections, OAuth consent, tool review and per-call approval, disconnection and CLI deactivation revocation) were already on main via an earlier cherry-picked path with different SHAs, and shipped in v0.20.0. The merge connects the branch history; conflicts resolved with main's version. No migration, no visible change. (CB-250)

### Fixed

- **Room headers now show all participating socios and make the global Pause control clearer (CB-293).** The room header no longer shows only the lead socio's avatar; it stacks the active socios that answer there and lists their names in the status line. The app-wide Pause/Resume button now reads "Pause all socios" / "Resume all socios", and the room status line notes when all socios are paused. Breadcrumb intermediate items no longer grow unpredictably, removing the unexplained gap some routes showed.
- **Flake and Iggy avatars no longer carry conflicting baked-in backgrounds (CB-295).** Both Miami-native Locals now have transparent backgrounds, so the app's location- and theme-matched surfaces show behind them instead of a duplicate sunset or foliage backdrop.

## v0.25.5 (2026-10-29)

A quick fix for an unexpected side effect of adding new character options.

- Existing socios keep their character assignment when the roster grows (CB-294)

### Fixed

- **Existing socios keep their character assignment when the roster grows (CB-294).** Migration 19 backfills `dots.character` using the pre-expansion four-Local roster for socios that never had a character chosen, so adding new Locals no longer shifts the hash-derived look of existing socios. New socios now store their resolved character on creation, making future roster expansions stable for them too.

## v0.25.4 (2026-10-29)

Telegram ingress hardened with signed replay proofs and schema-gated reprime.

- Telegram ingress replay protection and schema-gated reprime (CB-240)

### Fixed

- **Telegram ingress now rejects replayed messages across schema upgrades and after the bounded dedup window (CB-240).** Each inbound Telegram message gets a signed proof that binds it to the exact stored message. Reprimes use schema-gated validation so an older provenance key cannot be replayed against a newer schema version; the dedup map is bounded and TTL'd.

## v0.25.3 (2026-10-29)

Eight Miami-native character options are now in the picker, and creating a room lets you bring in several socios and people up front.

- Four new Locals: Lino, Flake, Iggy, Rosy (CB-272)
- Pick several socios and people, and add a description, when creating a room (CB-278)

### New

- **Four new Miami-native character options: Lino the rooster, Flake the dolphin, Iggy the iguana, and Rosy the roseate spoonbill (CB-272).** They ship as static avatars for now; animation parity with the original four Locals comes later. The character picker offers all eight, and a socio's chosen Local (or the one its id hashes to) shows in the chat header and notifications.

### Changed

- **Creating a room now lets you pick several company socios and invite people up front, and add a description (CB-278).** The New room dialog adds an optional "More socios" multi-select (each starts as a request a workspace admin approves), an optional "Invite people" multi-select from the workspace, and an optional description / purpose textarea. The lead socio is still picked first; the creator's own membership is implicit (admin). The description textarea scrolls into view when focused, fixing the mobile PWA issue where the virtual keyboard covered it.

## v0.25.2 (2026-10-29)

Node 26 plugin data route fix

- Fixes every bundled plugin's data routes (the calendar's /state, /events, etc.) which returned 500 on Node 26: undici reads the duplex getter on the raw Hono request passed as new Request's init, and the brand check throws Illegal invocation. The data route now builds a plain RequestInit from the raw request's parts, with duplex half when there is a body

### Fixed

- **Bundled plugin data routes (calendar, social-strategy) no longer return 500 on Node 26 (CB-203).** Node 26's undici reads every property of the `RequestInit` passed as the second argument to `new Request()`. The plugin data route forwarded the raw Hono request (`c.req.raw`, a `@hono/node-server` `Request$1`) as the init, and reading its `duplex` getter fails a brand check ("Illegal invocation") on Node 26 — breaking every bundled plugin's data routes with a 500. The route now builds a plain `RequestInit` from the raw request's method, headers and body, with `duplex: 'half'` when there is a body. Rebuild the app image from this tag.

## v0.25.1 (2026-10-29)

The sidebar is now organized into collapsible sections: workspace apps have their own Apps section, bottom links are grouped by function, and every section can be expanded or collapsed. Socio also moves to Node 26.13.0, the latest LTS.

- Sidebar organization with collapsible sections (CB-276)
- Move to Node 26.13.0 LTS (CB-203)

### Upgrading

- **Socio moves to Node 26.13.0, the latest LTS (CB-203).** Every image built from this repository (app, browser, dispatch, apps runtime, coding sandbox) and CI's image now use `node:26.13.0-bookworm-slim`, pinned by digest, instead of 24.22.1; rebuild them all from the release's tag. The Dockerfiles install `corepack` with `npm install -g corepack` first, because Node 26 dropped corepack from the base image. In a checkout, use Node 26.13.0 (`nvm use` reads `.nvmrc`): package.json's engines now ask for `>=26.13.0 <27`, and an older Node fails the install. Node 26 ("Lithium") became LTS on 2026-10-28.

### Changed

- **Sidebar sections: workspace apps have their own Apps section, bottom links are grouped by function, and every section can be collapsed.** Workspace apps and installed plugins live under an **Apps** section; Telegram sits under **Integrations**, Settings & setup under **Settings**, Operations and Platform under **Platform**, and Help under **Help**. Collapse state is saved per person in this browser's `localStorage` (CB-276).

## v0.25.0 (2026-10-29)

You can now delete a Space you no longer need and restore it later; Rooms shows clearer notices and fixes, and buttons, pending messages and menus read better in light and dark. Coding-session and coding-gateway work is included but stays off by default.

- Delete a Space, and restore it (CB-277)
- Rooms follow-ups: removed-member notice, immediate mute, touch-friendly buttons, composer placeholder
- Readable buttons, pending messages and menus, in light and dark (CB-219 follow-up)
- Coding sessions in the Computer panel and coding gateway, off by default (CB-239, CB-267, CB-232)

### New

- **Delete a Space, and restore it (CB-277).** An editor of a private Space, or a workspace admin for any Space, can delete it from the Space's **Settings** tab, after a dialog that names what goes with it (its pages, page and Ask chats, shared memory, app, dataset and link-card shares, and socios' access) and asks for the Space's name. It is gone for everyone at once: the sidebar, lists, search, the ⌘K palette, socios, connected agents, apps and datasets shared with it, embedded views and link cards all answer as if it never existed, and apps shared with it drop their open connections. Nothing is erased: admins see it under **Settings → Deleted Spaces**, with who deleted it and when, and **Restore** brings everything back; it is kept until an admin restores it. Both are in the workspace audit. A Space a socio saves new pages to by default, and the workspace's last Space, can't be deleted; during a deploy, deleting waits until the previous release has stopped (a 409 says to try again in a few minutes). Socios have no tool to delete a Space.

- **Coding sessions: your sandboxes in the Computer panel, private results in rooms, extractions delivered to apps, and plugin WebSockets (dark, CB-239, CB-267, CB-232).** A socio's Computer panel gets a **Coding** tab with your coding sessions on that socio (status, repository, branch, age and the workspace's disk) and **Stop**, which ends one as `coding_stop` does; admins see everyone's and can stop any, recorded with their name. In a room, a coding session's results stay with the person it works for: everyone else sees one neutral line, and a long prompt's report there says only that it ended. An approved repository extraction now reaches the app that asked for it: apps that declare `"accepts": ["repo-extract"]` read it once (retries for 10 minutes) through `GET /api/apps/actor/extractions/:id`, with `extraction()` in `@socio/app-sdk`. Service plugins can take WebSockets, with the same checks as their requests and closed when access ends. All of it stays off behind `coding-sessions`, `repo-extraction` and `socio-actor-access`.

- **Coding gateway: the Responses API, personal plans and dispatch through the gateway (dark, CB-239).** The model gateway now also speaks the OpenAI Responses API to coding sandboxes, with the same checks as Chat Completions: the session's own model, only plain and custom function tools (never a provider's web search, file search, code execution or MCP), no stored state upstream, nothing that names the person, metering against the same budgets. An admin can let people run their own coding sessions on their own ChatGPT plan (Settings → Coding → Personal plans, off by default): only for the person's own session in their private chat, never in a room or for anyone else; the card says it runs on their plan, and Socio holds the plan's sign-in while the sandbox gets only its session credential. And the dispatch worker's Codex and Claude can call their models through the gateway, with an Anthropic Messages route for Claude, a credential per run and dispatch's own token budgets, so the worker needs no vendor key; models are marked **Dispatch may use it** under Settings → Coding → Models. Off until an operator deploys the switch (Upgrading).

### Fixed

- **Rooms follow-ups.** A member removed from a room no longer sees "Conversation not found." when they had it open: the room keeps its own "you are no longer in this room" notice. Toggling a room to Muted shows the crossed bell in the sidebar at once, without a reload. The Pinned and Members buttons in a room's header are a comfortable 44 px wide on a touch screen, not just tall. A long lead socio name no longer wraps the composer's placeholder to a second line; it is cut to fit on one line.

- **Readable buttons, pending messages and menus, in light and dark (CB-219 follow-up).** Primary buttons are a darker shade of the Socio teal, so their words are at least 4.5:1 at rest, hovered, pressed and disabled (a disabled one is grayed rather than faded); the teal stays for rings and bars. A message that is sending, queued or being read is no longer faded: it has a dashed outline on a light tint with its words at full contrast, yours and others' alike, beside the line that says where it is. Every sidebar row is 44 px tall on a touch screen, as the Rooms rows were, and the sidebar's quieter words (a chat's socio, Show all) and grayed text elsewhere are darker. The item a menu, a select or a picker has the keyboard on gets a ring in the brand color. Room members always see how many times a message's work may pass between the room's socios, even when its use and budget are hidden from them (`GET /api/rooms/:id/limits/handoffs`). Two people in a room with the same name are numbered by when they joined ("Ana Lima · 2") in Members, the people picker, the messages, presence and the leave dialog.

### Upgrading

- **Dispatch through the model gateway is a switch, off by default (CB-239).** Nothing changes on deploy: the worker keeps `DISPATCH_MODEL_ROUTE=vendor` and its keys. To move it, list the vendors' backends and mark models **Dispatch may use it** under Settings → Coding → Models, create the `company-brain-dispatch-gateway` network, set `DISPATCH_GATEWAY_SUBNET` and deploy with `deployment/portainer/dispatch-gateway.overlay.yml` (the app gets `GATEWAY_DISPATCH_SUBNET`, the worker `DISPATCH_MODEL_ROUTE=gateway` and `DISPATCH_GATEWAY_URL`), then set the worker's vendor secrets to `none` and drop the vendors from `EGRESS_ALLOW`; deployment/actors/README.md §10 has the steps and the way back. New app settings over env defaults: `CODING_PERSONAL_PLANS` (off), `DISPATCH_GATEWAY_RUN_TOKENS` (50 M) and `DISPATCH_GATEWAY_DAILY_TOKENS` (500 M). One expand-only migration, `gateway` 5: a `dispatch` mark on coding models, `gateway_options`, `gateway_dispatch_credentials` and a `plan` column on coding sessions. The coding sandbox's managed OpenCode config gains a `socio-responses` provider: rebuild `socio-coding` when coding sessions are deployed.

## v0.24.0 (2026-10-28)

Spaces can now be private to the people you choose, each Space keeps a shared memory its editors approve, and socios remember what came out of your earlier chats. Socios can also make a Space for you once you approve it, and issues show the issues they mention as chips and can be linked as related.

- Make a private Space for yourself and the colleagues you choose: people outside it don't see it at all (CB-181)
- Keep a shared memory in each Space: anyone can propose what the team knows, its editors approve it, and socios use it in their answers (CB-181)
- Socios remember the decisions and results of your earlier chats, which you can see, search and delete under Memories (CB-180)
- Ask a socio to make a new Space for you; nothing is made until you approve it (CB-271)
- See the issues an issue mentions as chips, and link issues as related on the board (CB-274)

### New

- **Socio access for app authors: the contract test kit, the guides and the build (dark, CB-232, CB-239).** App authors get `@socio/app-sdk/check`, a test kit their CI runs to prove the app refuses forged, stale and replayed envelopes, decides each action by the tier its manifest declares rather than by HTTP method, keeps socios away from admin actions, and runs a consequential action only once, after the person approved those exact parameters. The SDK has a developer README, and admins get a **Socio access for apps** help page (adopting the contract, tiers, **always ask**, background datasets and Space write access). A socio's deletes through the data API now need the person's approval for that exact call, consumed once by Socio (no app can delete through the data API yet, so nothing changes today). Operators get `deployment/actors/README.md` for turning these features on, and opt-in image targets `app-browser`, `coding-egress`, `coding-git` and `socio-coding` (OpenCode 2.2.0, pinned by checksum, since 2.1.4 was never published; the sandbox runs from the image's local ID), and `deployment/portainer/coding.overlay.yml` for the app's side of coding sessions. Service plugins can now declare consequential actions too, each one approved by the person and run once, with continuations for their queued work, and the SDK and its kit support plugins (`CB_APP_ID=plugin:<id>`). Everything stays behind flags that are off.

- **Socios can make a Space for you (CB-271).** Ask a socio for a new Space ("make a Space called Design, then unfurl this article into it") and it proposes one with the new `create_space` tool. Nothing is made until you approve it on the approval card, which shows the Space's name, its description and who will see it; this approval can't be bypassed or left to automatic review. A member's socio makes a private Space with them as its editor, as the create dialog does; an admin's can also make one for the whole workspace. The socio is given the new Space and can add pages to it right away in your own chat with it; it uses a private Space only where everyone in the chat can see it, so not in a room with others or a Telegram group. It won't make a second Space with the name of one you already see. Connected agents can't make Spaces.

- **Socios using plugins for you (dark, CB-232).** Plugins take part in socio access the same way apps do, with one set of rules: who may use a plugin is still its install's audience (**Admins only** or **Everyone**), and a socio acting for someone needs that person's grant for the plugin, whose read or write access matches the plugin's own read and write scopes. With **Socios use apps for you** on for a person, a socio uses the calendar's tools only after asking with `request_app_access` (`app: "Calendar"`): a read grant lists events and can't add, change or delete them. Narrowing a plugin to admins, disabling or uninstalling it ends socios' grants for it at once, and a revoked grant's open plugin streams close. Service plugins get the signed `x-cb-actor` envelope (`aud: plugin:<id>`) and, when a plugin passes its `x-cb-obo` back, Socio's plugin data routes act as that person or socio instead of an admin; a plugin can declare a `delegation` contract in its manifest so socios may open it. The runtime now passes a plugin only identity headers the proxy signed, `x-cb-person` included, and gives each plugin task its envelope key (`CB_ACTOR_KEY`). The legacy `plugins:read`/`plugins:write` connection scopes still cover the social planner only. During a deploy's overlap, a plugin reached through the older app gets no identity headers until the app is updated. While the flag is off, which it is, socios use plugin tools as before; nothing to do.

- **Socios using apps for you: the apps proxy and the app SDK (dark, CB-232).** The apps proxy can now serve a socio acting for a person: it takes the app browser's short-lived credential with a per-request proof of its context, checks the grant on every request, and sends the app a signed, one-minute `x-cb-actor` envelope instead of the person headers, so an app can tell a socio from the person and never mistakes it for the owner. The app browser reaches apps through a separate internal listener (port 4312, socio sessions only, from its own network). Open responses and WebSockets of a grant close when it is revoked; consequential actions go through the person's approval card. A new SDK for app authors (`packages/app-sdk`, for Hono, Express, plain Node and fetch handlers) verifies the envelope, authorizes each action by the tier its manifest declares, asks the person to approve consequential actions and calls the data API on behalf of the request. Manifests gain an optional `delegation` block (`ownerColumn` is refused until row ownership ships); promoted apps receive their envelope key at start; the app runtime passes identity headers on only when the proxy signed them. People's sessions get the envelope too only while **Socios use apps for you** is on for them; it is in development and off, so nothing changes yet. A new table records each app's key epoch (apps 7, expand only); nothing to do.

- **Rooms: socios in Telegram groups, through topics linked to a room (dark, CB-214).** A room admin who is also an admin of the Telegram group links a forum topic to the room: **Telegram topic** in the room's ⋯ menu gives a one-time code, after confirming who reads the topic, which they send in the topic as `/bind@yourbot <code>` from their linked account. There, a room member who mentions or replies to the bot talks to the room's socio as themselves, and its reply is posted in the topic. Anyone else, linked or not, is told once and nothing of theirs reaches the room or another person's turn; room admins see who wasn't answered, and people seen in the group, to invite. Existing team topics are unchanged, their readers too, and writing in a linked topic makes no one a reader of the group's team topics; someone who reads one can make it a new room the same way, with nobody added, its old transcript staying with its current readers. Archiving the room, or **Unlink topic**, unlinks it. Groups now get Telegram's command menu: the chat skills, and `/bind` for their admins. Behind **Settings → General → Rooms**, off by default. Telegram migration 3 adds two tables (expand only).

- **Rooms: pinned facts and shared notes (CB-217).** A room has **Pinned** beside **Members**: facts its socio reads with every message, word for word. Room admins pin, edit and unpin; members propose a fact or a change, which waits for an admin; whoever pinned a fact can change or unpin it. Every change is a version with who and when, shown in each fact's history and the room's audit (never the words). A room keeps at most 30 pinned facts and 6,000 characters, so they always fit. The notes the socio keeps on a long room's earlier messages are shown there too, with each version, the turns it covered and whose turn wrote it, and their facts can be pinned. Two turns compacting a room at once no longer mix their notes: the first one's stands. Pins never hold a socio's private results or anyone's memories, and rooms still make no episodes. Chat migration 9 adds two tables (expand-only).

- **Private Spaces (CB-181).** A Space is for the whole workspace or only its people, and private now covers everything in it: its pages and their history, page chats, search, apps, datasets and link-card images shared with it, and its memory. People outside a private Space don't see it at all: not in the sidebar, search, the palette, links (a 404 like a Space that isn't there), socios' answers or connected agents' tools. Anyone can make a private Space for themselves and the colleagues they choose (the **+** beside **Spaces** is everyone's now); only workspace admins make or open a Space for the whole workspace, and they see every Space. Choose when making it or under the Space's new **Settings** tab, which also holds its people; private Spaces have a lock. A socio uses a private Space only if it was given the Space and everyone in the chat can see it (in a room, every member and everyone invited). Someone removed loses it at once, their own page chats about it included, and gets it back if added again.

- **Rooms with several socios: ask one by name, and socios hand work to each other (CB-206).** In a room with more than one socio, a message goes to the lead unless it names socios with `@` (type it, or pick one with **@** next to the message box, which says who the message goes to before you send it); several named socios answer one after another, in the order named. A socio can hand a message's work to another of the room's socios with a reason, which the room reads as a line between the replies, and each reply shows which socio wrote it. Every socio acts as the person who sent the message, with their access and approvals, within the same limits: one message's work may pass between socios at most **Handoffs per message** times (4 by default, Settings → General → Work per message; a room admin may lower it for their room under Members), and never twice from the same socio to the same socio, so socios can't bounce work back and forth. Stop ends the reply and whatever was to follow. Rooms stay behind **Rooms** (off by default). A new table is added at start; nothing to do.

- **Socios using apps for you: the data API checks whose request it is (dark, CB-232).** When an app calls Socio's data API for someone, it now passes who that is, and the app gets only what that person, or the socio acting for them, may do. A socio with read access can't write through the app, even if the app asks on its behalf. An app that adopts socio access can no longer write with its own token alone, except to the datasets it lists for its background jobs. Deleting data on a socio's behalf is refused until per-action approvals land. Apps that haven't adopted socio access work as before. Nothing changes for anyone yet: it sits behind the **Socios use apps for you** flag, which is off, and no app can adopt socio access until the apps phase lands. Each server now records access contract 2, so during the first deploy with this change no socio access is granted until the older server has stopped.

- **Coding sessions: the model gateway (dark, CB-239).** The part of coding sessions that lets a socio's coding agent call a model without ever holding a provider key: an OpenAI-compatible Chat Completions endpoint on a separate internal listener, reachable only from the coding network and only through its egress proxy's stamp, with a fresh credential for each prompt that ends with it. A session can use only the model on its approval card, and only models on the operator's own servers unless an admin allows an outside provider for that repository. Requests are rebuilt from known fields: nothing that names the person, no client header, no provider-side tools and no linked images reach the backend. Each request reserves its tokens against the session's budget and the person's and the socio's last 24 hours at once (there is no server-wide budget), and only counts are kept, never prompts or answers. Admins get **Settings → Coding** for the models, the outside-provider repositories, the limits over `CODING_*` defaults and the last day's usage. It stays off behind **Coding sessions** until the sandbox and the sessions themselves land.

- **Coding sessions (dark, CB-239).** A socio can now run a coding agent (OpenCode) on a listed repository for the person it acts for: `coding_start` asks on a card that shows the repository, the base branch, the session's own branch, how long, the model and where it runs (and says plainly when code would go to an outside provider), the token budget, what it can and can't do, and who sees the answers in a room; every session, read-only or not, waits for the person's click. Approving creates the session in its own sandbox, with a fresh credential for every prompt and the socio's own Git identity, never the person's. `coding_prompt` sends work and waits while the turn allows; longer work keeps running, survives a deploy, and its result comes back in the conversation. `coding_status`, `coding_diff`, `coding_open_pr` (drafts only) and `coding_stop` complete the set, and the chat shows a session card with the repository, branch, model, state, tokens used and the pull request, with the agent's progress as it works. Only the person who started a session can use it, and only from that conversation; Telegram groups and scheduled runs are refused. Sessions end when stopped, after 30 minutes without a prompt, at their time limit or budget, or when access ends; their sandbox goes with them, unused workspaces go after 14 days, and the first refused request per host is in the access audit (`CODING_EGRESS_DIAGNOSTICS_URL`). Admins set the package registries sandboxes may read and how long unused workspaces are kept under Settings → Coding → Sandboxes, over `CODING_EGRESS_ALLOW` and `CODING_WORKSPACE_RETENTION_DAYS`. Everything stays behind the **Coding sessions** flag (in development, off). New tables are added at start (expand only); nothing to do.

- **Coding sandboxes and their egress, built dark (CB-239).** The groundwork for a socio to run OpenCode on a workspace repository for one person: the `socio-coding` image (OpenCode pinned by version and checksum, Git, Node 24 with pnpm, Python 3, a managed configuration that sends models and Git to Socio's gateway), the computer supervisor's sandbox API (one container and one internal network per coding session, created only from a spec fixed in its code, inspected after every create and removed if anything differs, commands only from a fixed list with the prompt on stdin), its start-up self-test that refuses to create sandboxes if anything outside resolves or answers, and the coding egress proxy, a sandbox's only way out: the gateway with a signed sandbox stamp, and npm and PyPI download-only, without credentials and without tunnels. Nothing runs yet: the supervisor creates no sandbox until an operator sets the image's digest, the proxy's stack service has no replicas, and coding sessions stay behind the **Coding sessions** flag until their last phase lands (deployment/coding/README.md).

- **Socios using apps for you: the app browser (dark, CB-232).** A new `app-browser` service, its image stage and an optional stack overlay (not deployed), and the socio tools `app_open`, `app_snapshot`, `app_click`, `app_type`, `app_screenshot` and `app_close`. Each approved access gets its own worker process, under its own user, running one Chromium with its sandbox on, locked to that one app: every request is fetched by the worker from Socio's internal apps listener with the access's credential added there, so no credential is ever in a page, a URL or the cookie jar, and nothing else is reachable, by request, name lookup or WebRTC. The service that routes the commands can't read the credentials it relays, and refuses to start if Chromium's sandbox isn't available. Only the person an access was approved by, through the same socio and in the same conversation, can use it; Telegram groups refuse, a room keeps the results private to that person, and a company socio can open only promoted apps and plugins. Nothing changes for anyone yet: it sits behind **Socios use apps for you** (in development, off), and apps can't be opened this way until the proxy phase lands.

- **Rooms: access audit and a security regression suite (dark).** A workspace admin still reads a room only in Operations, and every such view is now on the access log with the room: its transcript, what grounded it, its audit, and a room turn's trace, which also records who started the turn and which socio ran it, so the log traces a room's turn to them. A room in Operations is headed with its people and socios instead of an owner, and its new **Room audit** card lists who made it, joined, left, was invited, removed or refused, by name and never with content (`GET /api/operations/chats/:id/room-events`); a workspace admin's read of `GET /api/rooms/:id/events` for a room they don't administer is logged too. Runs lists a room's turns by role: a room admin sees every turn of the room, a member the turns their own messages started, each opening only their own traces, and each turn shows the person who started it. The socios admin page counts a room's members as its people and names a room's turns by who started them, and Operations' analytics no longer credit an unrecorded room turn to the room's placeholder owner. A new end-to-end suite covers cross-room leaks, removed members, invite abuse, forged speakers, history and stream access and every rooms route asked about a room the caller can't see; inviting now checks the caller's access to the room before the person invited, so an invite reveals neither. (CB-213)

- **Socios remember your earlier chats.** When a chat of yours gets long enough to be compacted (or you send `/compact`), the decisions, results, goals and open questions it kept, and what it was about, become your **episodes**: a socio brings the ones that match your message into a reply in your other chats, a small share of the recalled context, and the new `search_episodes` tool finds more when you mention an earlier conversation, each with its day and chat. Episodes are yours alone and only ever used in your own chats, never in a team topic, group or room. See, search and delete them (for real) under **Memories → From your chats**; admins set how long they are kept in Settings → General → Memory (180 days by default, `EPISODE_RETENTION_DAYS`), and only the leader deletes old ones (CB-180).

- **Rooms: each turn runs as the person who sent it (dark).** In a room the socio works with the sender's own access, files, connections, data, approvals and subscription, never the room's creator's, a room admin's or a socio's owner's; when the sender may not work there it stops and says so (ask a room admin for access) rather than use anyone else's. Personal socios never run in a room. What a tool returned in one person's turn, and a screenshot it took, stays theirs: other members, and the socio in their turns, see only that a tool ran, or that a request is waiting for its person's approval. Only the person whose access a request uses can see and decide it, never a room admin; it says which room it came from and that the socio's reply there is read by everyone, and it is decided and carried out only while they may still send in the room: leaving or being removed ends what they were asked there, and an archive or the room's socio being withdrawn ends everyone's. After a decision the socio carries on in the same work as before, on what is left of its time and tokens, in private chats too. A job's report in a room comes as the person who started it, while they are still a member. (CB-209)

- **Coding sessions' Git proxy and repository extraction for apps (dark, CB-239, CB-267).** The Git side of coding sessions: socios' coding agents fetch and push through Socio, which uses the GitHub App already connected for dispatch to mint a token for one repository and one request (read-only for fetches), never handing it to the agent, and revokes it when the request ends. Pushes go only to the session's own branch under `socio/<socio>/<session>`, and a new `coding-git` service checks each one first against a mirror of the repository: no changes to `.github/` or CODEOWNERS (in any case or lookalike spelling), no submodules, nothing shaped like a Socio token, every commit authored as the socio, and no co-author, email, issue-closing or CI-skip text in commit messages. Pull requests are drafts only, opened by Socio itself. Git requests are rate limited per session, and GitHub tokens per hour for the whole instance, so a busy agent can't use up the limit dispatch shares. Socios can also ask to give a workspace app (such as a Repomix app) a read-only copy of some paths of a private repository at one commit: the person approves every extraction, or gives standing access for one repository, path scope and app for up to 7 days on a separate card; the copy is sealed in the person's data space and only that app can read it, once, during the person's own request. Admins list the repositories, who may use them, push (after a short checklist) and extraction under Settings → Coding → Repositories. Everything stays behind the **Coding sessions** and **Repository extraction for apps** flags (in development, off), and nothing reaches it until the gateway listener and the coding sessions land. New tables are added at start (expand only); `coding-git` is a new image stage and an optional compose service (`coding` profile) that runs only when configured with `CODING_GIT_URL` and `CODING_GIT_SECRET`.

- **Rooms: members follow a room live, and lose it the moment they leave (dark, CB-212).** A room's members read it as it happens over one stream that stays open across turns (`GET /api/conversations/:id/stream`, and the runtime's connect), each seeing what the room may: other people's tool results, screenshots and approvals' notes come withheld, as in the history, and now in the transcript too. A member's streams close within a second when they are removed or leave, the room is archived or Rooms are turned off, also on the other server of a deploy. Only the person who started a turn or a room admin may stop it. Turning Rooms off stops the turns running in rooms and leaves them read-only for their members; turning it back on lets queued messages go on. A room's socios and limits now refresh each member's view of it.

- **Rooms: mentions, notifications and who's here (preview, CB-216).** Type **@** in a room to mention one of its members: the list shows only the room's people, and the one you pick is mentioned, even when two people share a name; a name typed or pasted without picking mentions nobody. Each member hears, through their own notification channels and choices, of mentions, of replies to their own messages and reports of their long jobs while they're away, and of invitations; never while they're looking at the room, never after they leave, never a tool's result. Each room's **⋯** menu has **Notify me about**: everything, mentions and my turns (the default), or muted, which shows the room's news quietly in the sidebar. The room's header shows the other members looking at it now, to members only; **Settings → Account → Notifications → Rooms** lets you hide yours. Help: [Rooms](/docs/rooms).

- **Rooms: your own queue, your own draft, and unread counts (preview, CB-215).** In a room each member sees, edits and cancels only their own queued messages; nobody else sees them before the socio reads them. A room admin also sees everyone's waiting messages and can cancel one (never edit it), which the room's audit records; a message whose writer left the room says it won't be sent. Once the socio has read a message it can no longer be edited or canceled. Drafts stay per person and room. A room with new replies from others shows bold in the sidebar with a count, which clears when you open the room, on all your devices (`POST /api/rooms/:id/read`); your own messages never count, though the report of a long job you started does.

- **Rooms in Operations, and who sees a room's use (CB-218).** Operations → Cost now shows **Who paid** (a person's own model subscription, the workspace, or not recorded for turns from before work cycles), **By room** (each room's cost, turns, tokens, people, socios, work cycles, handoffs and cycles stopped at a limit) and **Work cycles** (cycles, steps, the limits that stopped them, spend the provider didn't report, and time working beside start to end). A room's turn is credited to the person who sent the message, whose access it used, who paid, the room and the socio that ran it, so two people and two socios in one room each keep their share and a cycle with a handoff counts its spend once; turns from before work cycles stay unrecorded rather than guessed. A room's admins see its limits, its current message's time, tokens and spend, and the day's total once at least three people have written, in the room's **Members** panel; members see them too when an admin turns on **Members see their room's use and limits** in Settings → General → Rooms (off by default, over `ROOMS_BUDGET_VISIBLE`). Spend on someone's own subscription is never shown to anyone else in the room.

- **Rooms follow-ups: live replies, private reasoning, who wrote what (CB-212).** A room now updates over its live stream instead of polling: other people's messages show as their turn starts and the socio's reply as it writes it, with polling kept for when the stream can't be had. The model's reasoning in a turn that acted for someone else is withheld from every other member, as their tool results are, in the history, the transcript, the live stream, the runtime's connect and what later turns, recall and the shared notes read: others see only that the socio is thinking. Each reply records the socio that wrote it, and the room names that socio instead of the lead. A chat shared as a room shows its earlier messages as its former owner's, to members and in the model's labels, instead of "Team member". A turn that was refused or failed now says so under its message, for everyone in the room. Two people with the same name get different avatar colors. A queued message a room admin cancels during a turn disappears from its author's screen at once instead of showing as being read until the turn ends. The history no longer sends the server's note of whose turn each result was.

- **Issue references as chips, and related issues (CB-274).** Typing `#123` or `CB-123` in an issue's description or a comment shows a chip with that issue's key and title, which opens it; chips are read in one batch with the reader's own access, and a reference the reader can't see, or that doesn't exist, stays plain text. Code, links, `#1` in a heading, URL fragments and colors like `#fff` are left alone. Two issues can now be linked as **Related**, with no direction, besides one blocking the other: in an issue's side panel, anyone links an issue as **Related to** and removes related links, and admins also make one block the other (**Blocks**, **Blocked by**), change a link's type in place and remove any link (a pair has one link; `PUT` and `DELETE /api/issues/:number/links/:other`). Making, changing, removing or replacing a blocking link stays admin-only. `read_issue` and socios' `read_improvement` list `related` beside `blockedBy` and `blocks`, and `file_issue` and `file_improvement` take `related` for everyone (`blockedBy` and `blocks` for admins). One expand-only migration: a new `issue_relations` table (`issues` 15), so the release before runs on it. Help: [The Improvements board](/docs/improvements).

### Changed

- **Private socios are labeled everywhere (CB-269).** A "Personal" badge now marks a private socio in the chat sidebar, the socio crumb, chat headers and its home page, so you can tell your own socios from the workspace's at a glance.

### Fixed

- **Socio access and coding sessions, hardened before they turn on (dark, CB-232, CB-239).** An as-built check of every design-review item led to these fixes: the app browser's internal listener refuses every connection until its network's subnet is set, and the public apps host no longer takes socio credentials (development switch `APPS_SOCIO_ON_PUBLIC_HOST`); unauthenticated requests can't fill the access audit; a Git push revoked while it is being checked never reaches GitHub; the composer bar and Telegram buttons can't approve what must be decided on its card; extraction cards expire after 15 minutes; app logs drop Socio's tokens; coding sessions fail closed (each session enforced on its own, diff and status re-check access, one live session per workspace, report turns without tools, the outside model's host pinned at approval, the sandbox's proxy password redacted from agent output, an existing remote branch never pushed over); and a run of smaller fixes to the gateways, the coding sandbox and its egress proxy, the cards' text and the audit. Nothing is on yet, so nothing changes for anyone.

- **A room's note on an unanswered message speaks to the room, not the sender (CB-205).** When someone's turn was refused or failed, everyone else saw Socio's words to that person quoted under the message, such as "You can't start work in this room now". Others now read the reason about the sender, in the third person ("Nina's message wasn't answered: Nina can't start work in this room right now."), and the sender still sees what Socio told them. A provider's error text is still never shown; a failure of no known kind reads "The socio couldn't finish this turn."

- **A room no longer says Rooms are off when `ROOMS_ENABLED` turns them on (CB-212).** With `ROOMS_ENABLED=true` and nothing saved in Settings, the first page the server rendered had Rooms off (it left the environment's switch out), so a room said "Rooms are turned off" and hid Rooms while the server allowed them. The first page now has the same switch as the server and `/api/state`, the admin's setting over the environment's; the mini app log retention it showed is the one in force too.

- **A turn that waited only for approvals that all expired now ends at once (CB-212).** Its work cycle used to wait a week before it was tidied up; it now ends as soon as the last request expires or is withdrawn (its person left the room, say).

- **Rooms in the app (preview).** With Rooms on (Settings → General → Rooms, off by default), everyone gets **Rooms** in the sidebar: create a room with a company socio, or share one of your own chats as a room after confirming that everyone you invite reads its whole history. Invitations show on Home and in the sidebar, with what joining shares, and wait for **I understand** before **Join room**. A room shows who wrote each message (initials and name, **You**, the socio's name with a **socio** tag), sends each message to the room's queue so the socio answers it as its sender, and lets the sender or a room admin **Stop** a reply. Its **Members** panel lists people, invitations, roles and socios: room admins invite, change roles, remove, rename, archive and ask for socios, and the last admin hands the role on as they leave. Workspace admins let requested socios in from Settings → Rooms. With Rooms off nothing about rooms shows, and a room's link opens it read-only. Replies appear within seconds instead of streaming, for now. A room keeps the name it was made with when its first message would have titled it. A new `GET /api/rooms/:id/invitable` lists whom a room admin may invite. Help: [Rooms](/docs/rooms). (CB-212)

- **Shared memory for each Space.** A Space now has a **Memory** tab beside its pages: what the team knows together, one entry at a time, with who proposed each, in which chat, who approved it and every earlier version. Anyone who can read the Space proposes entries or changes, and a socio can propose one with the new `propose_space_memory` tool; nothing is used until one of the Space's editors approves it, and a socio's proposal always waits, whoever it acts for. Editors approve (in their own words if they like), reject, edit and retire entries, and manage the Space's people: editors and members (workspace admins are editors of every Space); a private Space's memory, like everything else in it, is its people's only (below). Socios that have the Space bring matching entries into a reply, in a small share of the recalled context and labeled as the Space's shared knowledge. Access is checked every turn: a person removed from a Space stops getting its entries at once, and a room gets them only when every member and everyone invited can read the Space (Telegram groups and team topics get none). Every change is in the workspace audit by id, never its words; what is out of use is deleted after Settings → General → Memory → **Keep retired Space memory for** (365 days, `SPACE_MEMORY_RETENTION_DAYS`), by the leader only (CB-181).

- **Rooms on a phone, with a keyboard and with a screen reader (CB-219).** The Getting started card no longer covers a chat's or a room's composer and its "thinking…" line (it waits for another page), and a room's composer gets the room a phone's keyboard leaves, as a chat's does. On a touch screen the room's controls are at least 44 px: the room list's rows, Pinned and Members, both mention pickers, the queued messages' Edit and Cancel, the panels' and dialogs' buttons, menus and close buttons. Focus moves into a pin being edited and a queued message's editor and comes back to Edit, goes to the message box once a queued message is canceled, and returns to whatever opened a room dialog; Escape in a pin's editor cancels the edit instead of closing Pinned. What the socio is doing (thinking, writing) is said politely, once per change, never the reply as it streams; the people picker says how many people fit; the Invitations count is read with its name; presence is read with the header rather than announced; the notification choices are labeled. Text in the room list, the empty room and the "@ you" mark now meets 4.5:1.

### Upgrading

- **Deploy order for plugins with socio access (CB-232).** Update the app before the apps runtime: the new runtime passes plugins only identity headers the app signed. Plugin services created before this release get their envelope key when they are next enabled, have their settings changed or are reinstalled. Turning on the app browser or the coding gateways needs their networks' subnets set (`APPS_INTERNAL_SUBNET` from the overlay, `CODING_GATEWAY_SUBNET` for the coding egress proxy's diagnostics); see deployment/actors/README.md. One expand-only migration (CB-239): coding sessions keep their sandbox's subnet and registry list (`gateway` 4, two nullable columns), so the release before runs on it.

- **Analytics rebuild for rooms, and an index for work cycles (CB-218).** `ETL_VERSION` goes to 9, so the analytics store rebuilds itself from SQLite once, with a new `work_cycles` step and new columns for where each turn ran, its cycle, who acted and who paid. The cycles module moves to schema 2 (an index on `work_cycles` by start, expand-only, so the release before runs on it). Update the app and any separately running analytics process together. `ROOMS_BUDGET_VISIBLE` is optional (off).

- One expand-only migration (CB-239): the model gateway's tables for coding models, their outside-provider repositories, limits, in-flight reservations, usage and dropped field names (`gateway` 1). The gateway listens only with `CODING_EGRESS_SECRET` set, on `GATEWAY_PORT` (default 4340), and accepts connections only from `GATEWAY_SUBNET`; leave them unset until coding sessions ship.

- **Episodes migration (CB-180).** The memories module moves to schema 2: a new `memory_episodes` table, expand-only, so the release before runs on it. No existing data changes and nothing is captured until chats are compacted. `EPISODE_RETENTION_DAYS` (1–3650, default 180) is optional.
- **Private Spaces need no migration (CB-181).** Existing Spaces stay open to the whole workspace. During the deploy a Space can't be made private (a 409, "try again in a few minutes") while the previous release still runs, since it would show it to everyone: each runtime records the `space-privacy` contract. Two new change-counter triggers (`space_members`, `space_settings`) are installed on boot.
- **Space memory migrations (CB-181).** The memories module moves to schema 3 (a new `space_memories` table) and the spaces module gets its first migration (`space_members`, `space_settings`); both expand-only, so the release before runs on them. Nothing is back-filled: every Space starts open to the workspace with no entries, and admins are its editors. `SPACE_MEMORY_RETENTION_DAYS` (1–3650, default 365) is optional.

- One expand-only migration (CB-209): `approval_requests` gains `cycleId`, the work a request was asked in, and an index by conversation and person (`approvals` 5). Requests from before carry on as before, in work of their own. Nothing to configure.

- One expand-only migration (CB-215): a new `room_read_state` table, each room member's read cursor (`rooms` 2). Nothing existing changes, so the release before runs on it.

- One expand-only migration (CB-216): new `room_notify_settings` (each member's notifications per room), `room_mentions` (the people each room message mentions) and `room_notices` (each room notice sent, so none goes twice) tables (`rooms` 3). Nothing existing changes, so the release before runs on it.

## v0.23.0 (2026-10-28)

Admins can now add a shared team calendar from Plugins, and connected agents can keep it up to date once a person approves it. Each plugin can now be opened to members as well as admins, and Learning can be set to look only at conversations that show a repeatable procedure.

- Add a shared Calendar from Plugins: week, month and agenda views, private events, and a private link to follow it in your own calendar app (CB-254)
- Let a connected agent add, change and remove calendar events once you approve its calendar access; sending the same booking again updates it instead of adding a copy (CB-254)
- Choose who can use each plugin: admins only, or members too (CB-254)
- Turn on Learning triage in Operations → Settings so only conversations that show a repeatable procedure go to Learning's analysis, and review each one's score in a new Triage list (CB-200)

### New

- **Socios using apps for you: the shared core (dark, CB-232).** The groundwork for a socio to use a mini app, plugin or coding gateway on behalf of the person it talks to, only with that person's approval: grants a person approves for one socio, one app and one conversation, short-lived credentials kept by hash so either server of a deploy accepts them, one access check that intersects what the person, the socio, the app and the grant allow, revocation that reaches every server within 5 seconds, and an append-only audit with no tokens or content in it. Nothing changes for anyone yet: it sits behind the new feature flags **Socios use apps for you**, **Coding sessions** (CB-239) and **Repository extraction for apps** (CB-267), all in development and off, and no app can be opened this way until the next phases land. The designs record the owner's decisions of 2026-10-28.

- **Socios using apps for you: asking, the approval cards and Socio access (dark, CB-232).** A socio can ask the person it acts for to use one of their mini apps for one task (`request_app_access`) and end it (`end_app_access`). The person decides on a card that puts what Socio knows first (the app by its own address and owner, the access in plain words, how long, and who in a room will see the answers) and the socio's words last, quoted and shown as plain text with hidden characters made visible. Only reading may skip the card, and only by the person's own choice per socio in **Settings → Account → Socio access**; changing data and taking actions always wait for a click, and an app can insist on asking every time. Consequential actions an app asks for show the exact parameters and can be used once; past 2 KB they must be opened before Allow works, and over 64 KB they are refused. Requests expire after 15 minutes. People see and end the access they granted under **Settings → Account → Socio access**, and admins see and end everyone's under **Operations → Socio access**. All of it stays off until an operator turns on `socio-actor-access`.

- **Learning triage: only conversations that show a procedure go to Learning's analysis.** Learning's new triage and checks run on the classification seam as its own use, with the seam's switch, threshold, daily cap, scrubbing, evaluation gate and the workspace's model; it is off by default, and off Learning works exactly as before. With **Learning triage** on (Operations → Settings, over `CLASSIFY_LEARNING`, `CLASSIFY_LEARNING_DAILY` and `CLASSIFY_LEARNING_THRESHOLD`), the model reads each finished conversation's scrubbed title and people's messages (never the replies, at most 1,500 characters) and scores whether it shows a repeatable procedure; once it has passed an evaluation against admins' labels, conversations it is sure are one-off are left out of the analysis. Each proposal that passes Learning's own checks is also checked by the model for a repeat of a rejected or published skill and for private details, counted as two new drop reasons. An analysis also starts when one session intent recurs in five sessions of a container's new conversations. Learning's page gains a **Triage** list per container, where admins see each conversation's score and intent and label it (the golden set for `pnpm run classify:eval -- --use=learning`), the use's calls, tokens and cost for the last 24 hours, and each run's skipped conversations and the tokens and cost its analysis reported; a proposal's evidence shows its triage. The nightly 02:00 pass and Analyze now are unchanged. Learning's runs table gains four columns at start (expand only); nothing to do. (CB-200)

- **A shared calendar, as a plugin, and plugins that run inside Socio.** Admins can install **Calendar** from **Plugins**: week, month and agenda views of the team's events in the calendar's time zone, with holds, cancellations, private events, locations and drag to move, and a private `.ics` link each person can subscribe to from their calendar app. Connected agents get `list_events`, `create_event`, `update_event` and `delete_event`, so an agent can copy bookings from Notion: an event sent again with the same source and page id updates the one already there instead of duplicating it. Each event records who created it and through which agent or socio, and the install's settings decide who may add and change events. The calendar is a new kind of plugin that runs inside Socio, with no service, Docker, app runtime or apps host, so installing it is the whole setup; it is offered on every instance and installed on none (`PLUGIN_CATALOGS=off` hides it). Every plugin now has **Who can use it** (admins only, or members too), which governs its page, launch, data, tools and feeds; each plugin has its own connected-agent scopes (`plugins:calendar:read`, `plugins:calendar:write`), and the older `plugins:read` and `plugins:write` keep covering the social planner only, never a plugin added since; socios in the app can use plugin tools for people who may use the plugin; a service plugin is told the person's time zone, and who they are (signed) when it asks for `person:read`; and the links an embedded plugin may open come from its own manifest instead of a fixed list. A new column records each install's audience (existing installs stay admins only) and the calendar's tables appear when it is installed. Connected agents need to be authorized again to get the calendar's scopes. Help: [Plugins](/docs/admin/plugins), [Calendar](/docs/calendar). (CB-254)

- **Rooms: membership, invitations and roles (dark).** Behind the Rooms switch (Settings → General → Rooms, off by default), a room now has members: its maker is its admin, admins invite people for 7 days, an invite gives nothing until accepted with a notice that joining shows the room's whole history, admins rename, archive, remove people and change roles, and the last admin hands the role on before leaving, even in an archived room; deactivating a room's last admin makes its earliest remaining member admin, and a room with nobody active left is archived and kept. Company socios join a room when a workspace admin authorizes them, and leave when one withdraws them. One access rule now answers every chat route (`roomAllows`): a private chat works exactly as before, a room's active members read it and send per role, and a removed person, a pending invite and a workspace admin get nothing; a removal ends the person's access, running turn and queued work at once. With Rooms off, rooms are read-only. Every change and refusal is in the room's audit, never its messages. The API is `/api/rooms`; the app's room screens come later. (CB-208)

### Changed

- Pages, their revisions, review receipts, page conversations, search index rows and use counts are now written through the Spaces pages repositories on the data layer, each change as one unit of work that waits its turn behind another in progress, including the page conversation's lease and a page use counted while a socio reads it. Nothing changes on screen; no migration. (CB-110)

- Data space datasets, files, grants and their audit are written through repositories on the data layer: saving, deleting and moving a file, revoking a grant and a folder's grants each wait their turn behind another change in progress instead of landing inside it; no visible change, no migration (CB-110)

- **Mini apps moved onto the new storage layer (CB-110).** Mini apps, their sessions on the apps' own addresses, grants, versions and build and start attempts are now written through the apps' own repositories on the same data layer as the board. Registering, packaging, promoting, updating and deleting an app each still run as one transaction that waits its turn behind another change in progress, and signing in to an app, signing out, sharing an app and ending a person's app sessions now wait their turn too instead of landing inside another change. No migration and no visible change.

- Feature flags, workspace chat skills, service accounts and their keys, Souls, Learning (evidence, published skills, analysis runs and proposals), the data space's S3 move and re-seal, a backup copy's runtimes and the migration runner's own records are now written through repositories on the data layer, in the same transactions as before. Saving or clearing a flag rule, choice or plan, removing a workspace skill, recording a file's move to S3 or its new seal, and a service key's last-use stamp now wait their turn behind another change in progress instead of landing inside it. Nothing changes on screen; no migration. (CB-110)

### Upgrading

- One expand-only migration (CB-232): `approvals` 6 adds four nullable columns and an index to approval requests, for actions an app uses once and for long parameters a person opened. It runs under a start-first deploy; the previous release ignores the columns.

- Two expand-only migrations (CB-232): new tables for socio grants, their credentials, contexts and audit (`actors` 1), and `runtime_contracts` (`runtime` 3), where each server records the access contract it enforces; nothing is issued while an older server is still running. Both run under a start-first deploy. Nothing to configure: the new flags `socio-actor-access`, `coding-sessions` and `repo-extraction` stay off unless an operator turns them on.

## v0.22.0 (2026-10-28)

Socios can now help with whatever is on your screen, each one has a Soul you can read, edit and restore, and Operations shows what turns cost. Updates no longer interrupt anyone: the new version starts beside the old one and takes over once it is ready.

- Ask a socio about the page, issue or dataset you are looking at, from a panel on every screen (Ctrl+J or ⌘J) (CB-26)
- Give each socio a Soul: its role and standing instructions, with every earlier version kept and one click to restore (CB-179)
- See what turns cost by model, socio, person and backend in Operations → Cost, with prices kept up to date every day (CB-195)
- Updates no longer interrupt chats: the new version starts beside the old one and takes over once it answers (CB-108)
- Use Telegram direct messages as a full client: a command menu, switching socios, and approvals with Approve and Deny buttons (CB-145)

### New

- **Pick your dictation language.** Settings → Account → Profile has a **Dictation language** select: Auto (the default) or one of the 98 languages the transcription server knows, by name. With a language chosen, Socio sends it as a hint with your own dictation, as the `language` field of a recording (`POST /v1/audio/transcriptions`) and as `input_audio_transcription.language` in live text's and self-hosted calls' realtime session; with Auto nothing is sent and the server detects the language. It is each person's own preference, read on the server for whoever is dictating, and an unknown code is refused. Javanese is left out until socio-voice's code fix ships, and Nynorsk is transcribed as Norwegian. Nothing to do. (CB-221)

- **Each message's work is bounded, and says why when it stops.** Every message, and everything it starts, now runs as one stored piece of work with limits the server enforces, in web chats and Telegram topics alike: the turn time limit, 2,000,000 model tokens (admins can set up to 20,000,000), 20 messages a minute per chat (queued ones included), and a spend cap only where the model reports its cost (none by default). Each model request reserves its tokens first, so a request that would pass the limit is never sent; the socio stops with a message saying which limit it reached, and Runs shows "Hit its message's limit" with the cycle in the trace. A message past the minute's limit is turned away with its text kept in the box. Where a model reports no cost the spend is shown as unknown rather than guessed, and tokens and time still bound it. What a message used is stored as it goes, so a restart neither loses it nor runs the same message again from nothing. Admins set the limits under Settings → General → **Work per message**, over `ROOM_CYCLE_TOKENS`, `ROOM_MESSAGES_PER_MINUTE`, `ROOM_CYCLE_SPEND_USD` and `ROOM_HANDOFFS_PER_CYCLE` (counted now, used once socios hand work on); rooms will only be able to lower them. Queued messages now go as their author's own turn. The new tables are added at start; nothing to do. (CB-211)

- **Voice calls on your own voice server.** Calls can now run self-hosted: speech becomes text on the transcription server's realtime socket (socio-voice's `/v1/realtime`, as live dictation uses), each thing said is a normal turn of the socio as the chat's owner (their sender stamp, the socio's model, tools, permissions, approvals and limits, stored in the chat like a typed message), and the reply is read aloud by an OpenAI-compatible speech server (`POST /v1/audio/speech`, PCM) or, without one, by the device's own voice. An admin picks **Cloud** or **Self-hosted** and the speech server in **Settings → General → Calls**, over `VOICE_BACKEND` (`cloud` when unset) and `VOICE_SPEECH_URL`, `VOICE_SPEECH_MODEL`, `VOICE_SPEECH_VOICE` and `VOICE_SPEECH_API_KEY`; keys follow dictation's rules and never reach the browser. When the voice server is down the call ends before it starts with the reason, and where cloud calls are set up the chat offers **Use cloud voice** for that call. The call view adds **Interrupt**, shows approvals waiting in the chat, and the chat behind it fills in each turn as it ends. Cloud calls work as before. Help: [Voice calls](/docs/voice-calls). (CB-265)

- **Apps on a socio's home page.** A socio's home page has an **Apps** section listing the mini apps it built that you can already open (your own, and those shared with one of your Spaces), each marked Published, In development or Unpublished, with a link that opens it in a new tab or, when unpublished, goes to the Apps page. The list comes from a new light endpoint, `GET /api/apps/dots/:dotId`, which reads the app registry only: it never probes a computer or the app runtime and never starts an app. Visibility is exactly the Apps page's, and another person's personal socio stays a 404, so its apps never show on a home page. (CB-260)

- **Plugins.** An admin can install a plugin on this instance from the new **Plugins** page; each one runs as its own Docker Swarm service on the workspace app runtime, embedded in the workspace or opened in a tab from its own apps-host origin, with a one-time launch code and a session that only active admins get. The first plugin is the social planner (`social-strategy`): week, month and agenda calendar, a composer with an X preview, a reply queue and voice notes, and admin-only MCP tools for planned posts and replies. It never posts to X; **Open in X** only builds an `x.com/intent/post` link that you publish yourself. Nothing is installed by default, and an instance without a plugin catalog offers nothing to install. The Docker socket is reachable only through a body-checking socket proxy that refuses privileged, host-network, bind-mount, capability, device, unpinned-image and other host escapes, strips environment and secrets from what it returns, and requires CPU, memory and process limits. (PR #1)

- **Use Telegram direct messages as a full client (CB-145).** Typing `/` in a direct message with the bot opens a command menu with the bot's own commands and every chat skill (`/grill_me`), kept current as skills change. `/new` starts a new conversation, `/socio` switches the socio with buttons or by name, `/stop` stops the answer in progress, `/memories` lists the memories your socios proposed and `/jobs` shows how your long-running jobs are doing. An approval notice now shows the request's details with **Approve** and **Deny** buttons. A memory a socio proposes during a direct message comes with **Keep** and **Turn down**. 👍 and 👎 on an answer count as its reactions, and a job started there keeps a progress message up to date. Group chats and forum topics are unchanged until rooms define them (CB-214).

- **Choose a socio's character.** Pick Sebas, Manny, Mingo or Rulo when you create a socio, and change it later in the socio's settings. The picker is a labeled radio group that works with the keyboard and fits narrow screens. Several socios can share a character. The choice shows everywhere the socio appears: the sidebar, its home, chats, calls, the command palette and push notification icons. Whoever can edit a socio's settings can change its character (the owner of a personal socio, admins for any socio), and each choice is recorded in the socio's audit. (CB-256)

- **Rooms switch and storage (dark).** Settings → General → Rooms has an admin's switch for shared rooms, off by default over a new `ROOMS_ENABLED` (on only for `true`, `1`, `yes` or `on`). Rooms are not usable yet: with the switch on nothing changes in chats. The card shows admins how many chats there are and that each is private (`GET /api/rooms/readiness`, admins only). Underneath, a conversation now has a kind, private or room, and a new rooms module stores room members, socios, limits, Telegram topic bindings and an audit of room changes; a room is owned by `room:<id>`, which no account can have, so every check that looks for a chat's owner finds nobody in a room until it learns the room rules. (CB-207)

- **See your connection to Socio.** A connection icon in the header shows whether this browser is online, reconnecting or offline, and its bars reflect the round trip to the server. While all is well it stays quiet; otherwise it says Reconnecting or Offline. Hover or tap for details: the latest round trip and the last few, the last check and the last disconnect. Whether the server answers comes from the poll the app already runs; the round trip is an empty `GET /ping` (204, no session, nothing in it) about every 30 seconds while the tab is in view and never while it is hidden or offline. The return of a lost connection is announced to screen readers, the pulse honors reduced motion, and it works on phones and in the installed app. (CB-263)

- **Drag files and folders into folders.** In Media, drag a file or folder onto a folder card or row, the folder tree, or a breadcrumb to move it there, including back to **All files**. Folders that can take the drag are outlined and the one under the pointer is highlighted, with no motion when reduced motion is on. Each file and folder also has a **Move to…** action for the keyboard, screen readers and touch. A move says where it went and offers **Undo**. The server still allows only your own files and folders, refuses a folder into itself or a subfolder and a name already taken where it lands, and now also refuses a folder moved straight into Socios, where it would pass for a socio's own folder and could not be moved again. (CB-255)

- **See and apply updates from the Platform page.** Operators see the releases newer than the running build on Settings → Platform → Updates, each with its notes and Upgrading steps, from a release feed they set there or with `UPDATES_FEED`: GitHub releases (`github:<owner>/<repo>`) or GHCR tags (`ghcr:<owner>/<image>`). A private feed's read token is entered on the card and stored sealed for that feed only, or comes from a swarm secret; it is never shown. Checks run every `UPDATES_CHECK_HOURS` (24, editable on the card; 0 only on demand), send a generic User-Agent and nothing about the workspace or its people, and notify operators once per new release. With the new opt-in updater sidecar, **Update to** guides the operator through every Upgrading step up to the target, then the app takes a backup with the configured backup settings (the off-site copy too, when it is configured; a failure changes nothing) and the updater changes only the image tag keys of the stack through the Portainer stack API, keeping every other env key, waits for `/healthz` to report the new version and rolls back on failure. Automatic updates are off by default; turned on, they apply only releases without Upgrading steps. Only operators can see or trigger any of it. (CB-259)

- **Feature flags and early access.** Features can now ship dark and be tried early, all inside Socio, with no outside flag service and no telemetry. Each flag is declared in code with a safe default, a stage (in development, early access, released), an owning area and a removal date, and the server decides it per request for each person: the default, `FEATURE_FLAGS` on the server, an operator's rule for the server (which can be locked), an admin's rule for the workspace (on, off, or for some roles and people), and a person's own choice where admins let people opt in. Admins manage them in **Settings → Features**, with every change in the workspace audit; people try features under **Settings → Early access**, and What's new marks early-access highlights with a badge. A socio only gets the tools of flags that are on for the person it works for. The first flag, `web-reads`, is on as before and lets an operator or admin turn `http_get` and `http_json` off for some or all people. (CB-169)

- **Plans for features.** Operators can define plans that include or leave out features and put the workspace on one, in **Settings → Features**. A feature a plan leaves out is off and admins can't turn it on; one it includes is on unless admins narrow it. Plan changes are audited. (CB-182)

- Ask a socio about the page, issue, dataset or schedule on your screen from a panel on every screen (⌘J or Ctrl+J, or the header), in your own conversation for that item with the socio you last asked; the socio sees the item only as you can see it, checked again on every message (CB-26)

- Save a link's full source to a page with `/unfurl`: X posts through FixTweet, videos and photos through oEmbed, and articles from their page, with the whole text, attribution and links rather than a summary, under a static link card whose images are copies in your Files, so nothing on the page loads from the linked site (CB-230)

- **A Soul for each socio.** Each socio has a Soul: its role and standing instructions, and optionally its voice, values and working style. Open it with **Soul** on the socio's home page or menu. Anyone who can use a socio can read its Soul and every earlier version, with who made each one and when, what changed from the version before, and a preview of what the socio reads. The owner edits a personal socio's Soul and admins edit a workspace socio's. A socio never changes a Soul. **Restore** puts an earlier version back as a new version, so the history is always kept. The Soul is in the socio's system prompt and changes only when someone edits it. It shapes tone and role and never overrides rules, permissions or approvals. (CB-179)

- **Sign-in and code access in the app.** Operators can narrow `AUTH_PASSWORD`, `AUTH_PASSKEY`, Telegram sign-in links, `AUTH_OPEN_SIGNUP`, the OAuth providers, `AUTH_ALLOWED_EMAILS`, `AUTH_ALLOWED_DOMAINS`, `AUTH_ADMIN_EMAILS` and `DISPATCH_CODE_USERS` under **Settings → Access**, without a redeploy. The environment stays the ceiling: the page can only turn a method off or take entries off a list, never add any. Every change needs the operator's password or a passkey again, bound to that one change and usable once. It ends the sessions that no longer qualify, stops the code runs of people taken off the code list, goes into an append-only history and is sent to every admin and operator. Changes that would lock the operator, or every operator, out are refused, and `pnpm run auth access-policy-reset` is the break glass on the server. Admins, members, service-account keys, socios and connected agents can't reach it. (CB-124)

- **What grounded chats, and time to report.** Operations → Knowledge maps which Spaces' pages socios read to answer, by Space and day (a page read, found in a search or open as the chat's page; each turn and page once), lists the pages that grounded the most chats, and counts dataset queries and recalls of the chat, which stay off the map. A chat's transcript in Operations shows what its turns read, written to the access log. Socios record references only (ids, kind and Space), never page, dataset or chat content. An item filed with **File issue** under a failed run is linked to the run, as is a socio's filing to its turn, and Reliability shows how long failures take to be reported. (CB-194)

- See what turns cost in Operations → Cost, by model, socio, person and backend, priced by effective-dated model prices from a daily price sync of public provider and community price lists, with admins' own prices winning from their date onward; turns without a price show as unpriced, and the sync's switch is in Operations → Settings (CB-195)

- Cost self-hosted backends and subscriptions with cost pools (fixed, written off or metered), shared hourly among their turns by weighted tokens, with idle capacity and the cheapest cloud price for the same turns beside them (CB-196)

- **Failure labels in Reliability.** Admins can label a failure that the rules leave **Unclassified** from its row under Recent failures. The panel shows the error text the model reads, with contact details and secrets scrubbed and the text cut to 300 characters. Opening the panel is written to the access log. A label counts within a minute, and every admin label also joins a golden set. **Operations → Settings → Failure labels** turns on suggestions from the workspace's default shared model. It is off by default, has a threshold (90%) and a daily cap (200 calls), and an admin's values override the `CLASSIFY_FAILURES*` environment defaults. A suggestion counts only when the model is at least as sure as the threshold and its model version has passed an evaluation against the golden set (20 labels or more). **Evaluate**, or `pnpm run classify:eval -- --use=failures --provider=workspace`, runs that check and reports per-label precision, recall and a confusion matrix. Every call is logged with its tokens, and with its cost when the provider reports one. Labels never override the rules' other categories. This is the shared classification and extraction seam (`server/classify`) that intent, themes and Learning will use; only the `workspace` provider ships. (CB-198)
- **Operations → Themes: what people come to socios for.** Each of people's sessions can get an **intent** (ask, write, analyze, automate, research, admin or other, a list admins can edit) and one to three **topics** with a hint of whether it seemed resolved, read by the workspace's model from the chat's title and the session's first three messages, scrubbed and cut to 300 characters. The new Themes page shows sessions by intent and by theme (topics grouped by their words, by week) with how they ended, and Value gains **Completion by intent**. A theme is named only when at least three different people had sessions on it; smaller ones are only counted. Both are off by default with their own switch, threshold and daily cap in Operations → Settings (over `CLASSIFY_INTENT*` and `CLASSIFY_THEMES*`), and the model's labels count only after it passes an evaluation against admins' own labels, set in Themes' Review card (on the access log). `pnpm run classify:eval` takes `--use=intent` and `--use=themes`. (CB-199)

### Changed

- **A design for shared rooms (CB-205).** A design sets out how several people will share one conversation with a socio: a room is the same conversation with members, each turn runs as the person who sent the message, work is bounded per cycle, private memories and tool results stay private, and existing Telegram team topics stay as they are until a room admin converts one. `src/shared/rooms.ts` holds the shared rules the coming work builds on. Nothing changes in the app yet.

- **Telegram team topics keep each person's context their own.** In a chat with other people in it, every person's message now reaches the socio after a label Socio writes from who sent it, so a label someone types is only their text, and two people with the same name stay two people. One person's private tool results and approval details reach only their own later turns: anyone else's turns, `recall` and the chat's notes get only the tool's name and whether it worked. The chat's notes are written for everyone, naming who said what, and notes kept while the chat was one person's own are never used there: they start over once. The socio uses a person's time zone there only if they shared their profile with team chats; otherwise it says the time is the workspace's (Operations' time zone). Private chats are unchanged. (CB-210)

- Deploys no longer interrupt anyone: the new release starts beside the old one and takes over once it answers its health check, while the old one finishes its running turns. One of them at a time runs the scheduler, Telegram, backups and the other background work, and hands it over in under a second; a chat that reconnects to the other one keeps following its turn, and Stop works from either. Database changes now only add things unless marked otherwise, so the previous release keeps running on the new schema, and from now on going back a release needs no restore (CB-108)

- Pick a chat's model, a socio's default model and the page chat's socio from the app's own menu instead of the browser's list, grouped by where each model runs and usable with the keyboard and touch (CB-257)

- **Add xAI Grok as a shared model.** Setup and the in-app admin help now explain how an operator adds Grok on Settings → Platform as an OpenAI-compatible backend: base URL `https://api.x.ai/v1`, an xAI model id such as `grok-4`, and the xAI API key, which is stored sealed and never shown again. It is a shared backend billed to that key's account; people cannot connect a personal Grok key. No code changed. (CB-252)

### Fixed

- **Dictation and source links on a chat's first message.** The new-chat composer now has voice dictation and the **Add source page link** action, like a running chat. The link button explains itself with a tooltip in both places. (CB-266)

- **Personal socios and `shared/`.** Copying a file to `shared/…` from a personal socio no longer lands silently in a `shared` subfolder of its own folder. It now fails with a clear message pointing at a plain path its computer already reaches, because `shared/` is only a company socio's shared computer folder. (CB-268)

- **Computer disk usage on Health.** v0.16.0 said Operations Health shows each computer's volume space; in production it never did, because Docker took over 45 seconds to size the volumes and the supervisor gave up after 4. Disk usage now comes from a separate read-only Docker proxy that can only read volume and container sizes (`GET /system/df?type=volume` and `GET /containers/json?size=true`) and answers only for this deployment's computers; nothing privileged reads the volumes. It is measured every 15 minutes in the background, never during a sample, and Socio computers shows each running computer's workspace, browser profile and private volumes together, its container layer, and when they were last measured. When the proxy is not set up or Docker fails, the Disk column says so instead of a dash. The supervisor no longer calls `df` at all. (CB-197)

- **Read the Datasets list on a phone.** On a narrow screen a card's button or form now sits under its title and description at full width, so the description no longer squeezes to one word per line. This applies to every card with a header action: Datasets, Files and Socio access on the Data page, a dataset's Tables, Apps, and the Platform page. The Datasets table wraps long names and leaves Retention and Updated to each dataset's page on phones. Wide screens look as before. (CB-262)

- Dropdowns in settings (External MCP connections, dictation, context, chat skills) no longer cut off the chosen value (CB-258)

- A page with a bold link (`**[text](url)**`) or other nested formatting opens in the visual editor again instead of falling back to Markdown source (CB-230)

- **Not found in the help center.** A help article that doesn't exist, or that your role can't open, now shows an **Article not found** page inside the help center, with its navigation, a link back to the help center and a button that opens search, instead of "Something went wrong. Reloading usually fixes it." The page is the same either way, so it still doesn't say whether the article exists, and the answer is still a 404. Elsewhere in the app, a page that answers 404 shows Not found rather than the reload message. (CB-264)

### Upgrading

- Deploy this release **stop-first** (`APP_UPDATE_ORDER=stop-first`): the running release predates the leader lease. Before it, point every proxy host that forwards to `node-1:4310` at `company-brain_app:4310` on the proxy network: the app no longer publishes port 4310 (`PUBLISHED_PORT` goes from the stack env). After it, set `APP_UPDATE_ORDER=start-first` (the default); later releases deploy start-first. Migrations `runtime` 1 and 2 and `apps` 6 add tables only. Steps, checks and rollback: deployment/portainer/README.md (CB-108)

- **Add the computers' disk usage proxy.** Build the supervisor image (`--only supervisor`; its tag moves to `b6932d3-dot-auth-isolated-v2`), then update `company-brain-computers` with its new `disk-usage` service, then the app, whose stack file adds `COMPUTER_DISK_USAGE_URL`. No secret, network, migration or computer image changes; deployment/portainer/README.md has the steps and checks. (CB-197)

- **Create the updater token secret before deploying this stack file.** `company-brain.yml` now mounts `company_brain_updater_token` into the app: create it with the value `none` to keep the updater off (the Updates card then only notifies), or with a random value (`openssl rand -hex 32`) to use the updater. Resend every stack env key as usual, plus `UPDATES_FEED` (empty or a feed), `UPDATES_CHECK_HOURS=24`, `UPDATES_AUTO_APPLY=false`, `UPDATER_URL` (empty) and `UPDATER_TOKEN_SECRET=company_brain_updater_token`. No database migration: the settings live in the existing settings and secret settings, so the previous image still opens the database. Only the app image changes. (CB-259)

- **Optional: install the updater sidecar.** Build `company-brain-updater:<tag>` (`node scripts/build-images.mjs --only updater`; a plain build skips it), create `company_brain_updater_portainer_token` with a Portainer API key that may update the `company-brain` stack, deploy `deployment/portainer/company-brain-updater.yml` as its own stack `company-brain-updater` with `UPDATER_IMAGE_TAG` and `UPDATER_PORTAINER_URL`, then set `UPDATER_URL=http://company-brain-updater:4350` on `company-brain`. The steps are in deployment/portainer/README.md. It updates only the stack it is configured for, never itself. (CB-259)

- **New `flags` tables.** The `flags` module adds its first migration (rules, people's early-access choices, plans and the workspace's plan); it runs at start and changes no existing data. The optional `FEATURE_FLAGS` variable (e.g. `web-reads=off`) sets this server's defaults; the stack passes it through, empty by default. Nothing changes until someone sets a rule. (CB-169, CB-182)

- A new `ask` migration (version 1) adds the `context_threads` and `ask_preferences` tables; it runs on start and changes no existing table (CB-26)

- **Rebuild the app image.** The first boot applies module `media` migration 5, which adds the `media_embeds` table that records link cards' image copies. An older image refuses a database migrated by this one: to go back, restore a backup taken before the upgrade. No setting changes; `unfurl_link` uses the existing web read settings (`WEB_*`) and the socio's web research permission. (CB-230)

- **Keep a verified pre-upgrade database backup.** SQLite workspace advances from 15 to 16 and a new rooms module starts at 1. Workspace 16 adds three columns to conversations with constant defaults and a partial index, so it rewrites no table and is instant: every existing chat becomes `private`, with no creator or conversion date filled in, and no room rows are made. Private chats keep their readers, history and links. Older images refuse the newer schema, so rollback requires restoring the pre-upgrade database with the old image and deliberately recovering later writes. Were an older build forced onto the migrated database, it would show any room to nobody (its owner is no person) and lose nothing. Never drop the new columns to go back. (CB-207)

- Workspace migration 17 adds `socio_souls` and makes version 1 of every socio's Soul from its role instructions, word for word. The version is dated and signed by the audit line that last set them. Prompts stay the same, byte for byte, so prompt caches hold. `dots.instructions` is kept as a copy of the Soul's instructions for rollback; instructions edited on an older build after a rollback don't reach the Soul, so edit the Soul again after upgrading. Admins can no longer change a personal socio's instructions; its owner can. (CB-179)

- **Workspace migration 18** adds an optional `character` column to socios. It is instant and backward compatible: existing socios keep the character they had (it still comes from their id) until someone picks one, and new workspaces store Sebas for their first socio. Rebuild the app image; no other image changes. (CB-256)

- **Auth migration 4 (access policy).** It adds the `access_policy` and `access_policy_audit` tables and records how each new session began (`auth_session.signInMethod`). Sessions from before the upgrade have no method: they stay valid while their account has a way in. Nothing changes until an operator saves a policy. (CB-124)

- **Telegram schema 2 (CB-145).** A new `telegram_replies` table records which socio answer each bot message in a direct message shows, for reactions; the migration runs at start. Older images refuse the newer schema, so a rollback needs the pre-upgrade database. Chat skills can no longer be named `new`, `socio`, `stop`, `memories` or `jobs`. An existing workspace skill with one of those names keeps working in the app, but in a Telegram direct message the bot's command takes the name.

- **Migrations and an analytics rebuild.** This update migrates runs 4→5 (`run_refs`), issues 13→14 (`issue_runs`) and data 9→10 (the data audit's chat) and bumps the analytics ETL to version 5, so the analytics store rebuilds from SQLite after the deploy. Update the app and any separately running analytics service together, and keep a verified pre-upgrade backup: an older image refuses the newer module versions. Turns from before the upgrade have no grounding. (CB-194)

- Operations migrates SQLite 3→4 (model prices and cost pools) and the analytics store rebuilds once (ETL version 6). The price sync is on by default in the production image (`OPS_PRICE_SYNC=off` or the Settings switch turns it off for offline installs; it sends a generic user agent and no identifiers). Keep a verified pre-upgrade backup: an older image refuses the migrated database (CB-195, CB-196)

- **New module `classify` migration 1, and an analytics rebuild.** The first boot adds the `classify_labels`, `classify_calls`, `classify_evals` and `classify_cursors` tables. `ETL_VERSION` goes to 7, so the analytics store rebuilds itself from SQLite once, and a new `labels` ETL step reads the labels. Update the app and any separately running analytics process together. Nothing calls a model until an admin turns on Failure labels. As with any module migration, rolling back to an older image means restoring a verified pre-upgrade backup. (CB-198)

- **Plugins are opt-in and need operator action.** Nothing changes unless you deploy `deployment/portainer/plugins.overlay.yml`, the only file that mounts the Docker socket (on `docker-socket-proxy` alone). To offer the social planner on one instance: build and push `company-brain-plugin-social-strategy` (`scripts/build-images.mjs`, target `plugin-social-strategy`) and pin its `name@sha256:` digest in both `SOCKET_PROXY_IMAGE_PINS` and `APPS_RUNTIME_IMAGE_PINS`; create the Swarm secret `company_brain_plugin_service_token` and add it to the app service's secrets; set `"no-new-privileges": true` in `/etc/docker/daemon.json` on every node; deploy the stack with the overlay, `PLUGIN_CATALOGS=bundled:social-strategy` and `PLUGIN_CATALOG_HOSTS` set to that instance's public host (Socio refuses to boot with a catalog on a host outside `PLUGIN_CATALOG_HOSTS` or inside `PLUGIN_CATALOG_DENY_HOSTS`, both operator settings); then an admin installs it from **Plugins**. Mini apps must be configured (`APPS_HOST`, `APPS_RUNTIME_URL`, `APPS_RUNTIME_TOKEN`). The `plugins` schema migrates on boot (empty tables); the planner's tables are created only when it is installed. Rebuild the app and apps images; CI's image now installs Go for a socket-proxy test, so rebuild it too. Plugin services have not yet been run against a live Swarm. (PR #1)

- **Connected agents ask again for plugin tools.** Plugin tools need the new `plugins:read` (list) and `plugins:write` (add and change) scopes on top of an admin's role and the install's permissions. Existing connections get none of them until the person approves the new scopes; a call outside the granted scopes is refused. (PR #1)

- **Analytics rebuild for intent and themes.** `ETL_VERSION` goes to 8, so the analytics store rebuilds itself from SQLite once, with a new `session_labels` step. No database migration. Update the app and any separately running analytics process together. Nothing calls a model until an admin turns on Session intent or Session themes. (CB-199)

## v0.21.0 (2026-10-26)

Read a role-aware in-app help center and follow first-use product tours that link each step to the relevant article. Socios and connected agents can also read the same docs through a new, separately consented MCP tool.

- Browse role-filtered help articles and search them in the app (CB-94)
- Read the same docs through a separately consented MCP tool (CB-94)
- Take first-use product tours that link each step to its help article (CB-253)
- Keep per-person tour progress and resume where you left off (CB-253)

### New

- **In-app help center.** A help center renders server-side Markdown as sanitized HTML at `/docs`, with full-text search at `/docs/search`, raw Markdown, and `llms.txt` summaries for agents. Twenty-seven articles cover getting started, chats, socios, privacy, Spaces, pages, goals, schedules, approvals, the improvements board, data and media, Telegram and connected agents for everyone, plus separate deployment, secrets, upgrades, backups and storage guidance for operators and settings, service accounts and learning guidance for admins. Each article is shown only to the audience it is for: public, admin and operator views are filtered on the server, and a missing or unauthorized article returns a 404 rather than revealing that it exists. Article content stays server-only; it is never bundled into client assets, and the client build rejects docs source and content imports. Pages are served private with no-store and a fresh viewer before lookup. (CB-94)
- **Docs for connected agents.** Socios and connected agents can list, read and search the same role-filtered docs through new `docs:read` MCP tools (`list_docs`, `read_docs`, `search_docs`). Docs access is a new, explicit OAuth scope and consent: existing issues and pages grants give no help access, and a person reviews the docs scope before a connection can read any article. The tools resolve the current person per stateless request and use the same shared docs catalog as the web help center, with canonical path validation and role filtering. No database migration is required for the scope. (CB-94)
- **Contextual onboarding guides.** First-use product tours (Driver.js) walk new people through getting started, goals, schedules, improvements and, for admins and operators, the admin and operator areas. Guides are filtered by role, module and configuration, so members see member guides and admins and operators see progressively more. Substantive steps offer a Read More link to the relevant help article (CB-94), and reading it opens in a new tab without losing your place in the tour. Tours respect keyboard control, focus order and reduced motion, work on mobile, and handle a missing target or route safely. They never send, save, approve or create anything. Progress is stored per person and per guide version: you can skip, dismiss, pause and resume, and a guide you completed or dismissed at one version can return when its content changes. (CB-253)

### Upgrading

- **Rebuild the app image.** This update adds the in-app docs content and onboarding preferences. No database migration is required: onboarding progress is stored in existing per-person preferences with a strict, versioned schema and a guide-level nested server merge, and the docs scope is held in existing connection settings. Dispatch, computer, supervisor, browser and apps-runtime images need no rebuild for these changes. (CB-94, CB-253)
- **Consent again for docs access.** A connected agent that already has issues or pages access does not gain help access automatically. Its person reviews and grants the new `docs:read` scope before it can list, read or search docs; until then its docs calls are refused. (CB-94)

## v0.20.0 (2026-10-26)

New socios start private to their creator, with an explicit choice to share them. Personal MCP connections let you review external tools and approve each requested call.

- Create private socios by default and choose workspace sharing explicitly (CB-251)
- Connect personal external MCP servers from Account settings (CB-250)
- Choose tool access separately for each socio (CB-250)
- Review every external call and retain its recorded outcome (CB-250)

### New

- **Personal external MCP connections.** Account settings accepts a name and a public HTTPS server URL on port 443, using Streamable HTTP with OAuth or no authentication for public tools. OAuth supports client metadata documents, dynamic registration and issuer-bound pre-registered client details, with an explicit scope review. Connections and credentials belong to the current person, including when a socio is shared. Private network endpoints, custom API-key headers and legacy SSE-only or local stdio servers are outside this increment. Third-party providers have not completed live OAuth acceptance; local protocol tests are not proof that a particular provider connects. (CB-250)
- **Review and grant tools explicitly.** Inspect the provider's complete tool schemas and descriptions, then select supported tools separately for each socio. A catalog refresh clears existing grants for another review. Inputs and structured outputs use bounded JSON Schema 2020-12 validation; unsupported keywords, other dialects, recursive or external references and excessive data are refused. Provider descriptions and permission hints remain untrusted data. Granting a general-purpose tool does not create provider-specific permissions for each operation it might expose. (CB-250)
- **A human decision for every call.** In your web chats, a socio can describe a granted tool and request one call with its complete arguments, limited to 4,096 UTF-8 bytes. Auto and bypass policies cannot approve external MCP calls. Before sending, Socio checks current account, conversation, socio access, credentials, grants and tool catalog again. Remote prompts, resources, sampling, elicitation and embedded applications are not enabled; these tools are unavailable to Telegram, scheduled, background and dispatch turns. (CB-250)
- **Disconnect and keep outcomes clear.** Disconnecting or removing a connection, or deactivating its owner through People or the auth CLI, invalidates its local credentials, consent attempts and grants. Reactivation does not restore access. A durable journal claims each business call once and keeps bounded, paged text or JSON results, including after connection removal. Interrupted or uncertain calls retain an unknown outcome and are never automatically replayed; verify them with the provider before taking further action. Socio cannot undo external changes. Disconnecting here does not revoke the provider's own authorization grant. (CB-250)

### Fixed

- **Make new socios personal by default.** Operators and admins now explicitly enable **Share with the workspace** to create a workspace socio; member-created socios remain personal. Creation and editing dialogs, sidebar tooltips and socio home labels explain visibility. Existing socios keep their ownership, and admins retain access to personal socio settings. Workspace socios still keep each person's conversations separate, while their shared computer files are available to everyone who uses them. (CB-251)

### Upgrading

- **Rebuild the app image and verify a fresh backup.** The first app boot applies module `mcp-connections` migration 1, adding connection settings, one-use OAuth attempts, socio grants and the call journal. It does not import connections or contact providers. No dispatch, computer, supervisor, browser or apps-runtime change is required. The previous app's strict startup guard rejects the new module: reverting to an unmodified older image requires a verified pre-upgrade database backup and its matching user-data snapshot. Preserve and reconcile later writes before restoring that backup. Do not remove migration records to bypass the guard. (CB-250)
- **Retain the existing encryption keys and canonical origin.** MCP credentials and pending PKCE state use the separate `mcp-credentials` sealing purpose and join the existing key status and resealing process. Keep `DATA_ENCRYPTION_KEY`, any previous rotation key and `SESSION_SECRET` available as appropriate. OAuth uses the configured canonical HTTPS `APP_ORIGIN`; there is no new provider secret required at startup. Server requests pin public DNS addresses and verify TLS. Browser consent URLs are checked before handoff, but Socio cannot pin a browser's DNS or control later provider navigation. (CB-250)

## v0.19.1 (2026-10-26)

Reduce issue-board rendering during successful refreshes while keeping changed cards current. The reported vertical scrolling jank in the iPhone PWA remains open; these measured improvements do not establish an actual-device fix.

- Reuse unchanged issue cards after successful refreshes (CB-249)
- Preserve fresh issue data while a move is pending or fails (CB-249)

### Changed

- **Avoid rendering unchanged cards on refresh.** Successful issue-list responses retain unchanged issue and assignee data. Changed votes, status, labels and names still update, and incoming lists still control ordering, additions and removals. Only changed cards need to render after an issue update. This reduces measured rendering work; physical iPhone scrolling acceptance remains outstanding. (CB-249)
- **Keep moves consistent with fresh server data.** Polls and detail responses preserve a pending move. If it fails, the board uses the latest known server state, retaining concurrent vote and text changes and keeping removed issues out of the list. (CB-249)

### Upgrading

- **Rebuild the app image.** This update introduces no database migration or configuration change. (CB-249)

## v0.19.0 (2026-10-26)

Follow parent and child pages directly, and write chat messages above a compact row of actions.

- Navigate page ancestors and discover a page’s children (CB-237)
- Keep chat text above grouped message actions (CB-238)

### New

- **Navigate existing page hierarchies.** Page breadcrumbs link to ancestors, with a full-path menu to keep the desktop header compact. Phones keep wrapping parent links above the page title, and parent pages list their direct children. All pages retains its existing browsing and search views and shows the complete known parent path on page cards. Navigation uses the current Space’s authorized page list; missing, ambiguous or cyclic parent trails are omitted rather than invented or repaired. (CB-237)

### Changed

- **Group chat actions beneath the draft.** Existing socio and page-chat composers give text its full width, then group source-link, attachment and dictation controls at the left and send, stop or queue controls at the right. Their toolbar buttons provide 44-pixel targets without extra gaps, and keyboard order follows text, tools, then send. Message submission, IME composition, dictation, attachments and queueing retain their existing behavior. (CB-238)

### Upgrading

- **Rebuild the app image.** These navigation and layout changes introduce no database migration, new page permissions or configuration. Dispatch, computer, supervisor, browser and apps-runtime images need no rebuild for these changes. (CB-237, CB-238)

## v0.18.0 (2026-10-26)

Import reviewed chat skills from public GitHub repositories, show supplied data as inline charts, and subscribe to one future issue-status match. Socios and connected agents can also enumerate the board, read recorded status history and file issues with dependencies.

- Review and pin imported chat skills before installing them (CB-144, CB-248)
- Read inline charts with an accessible table of their supplied data (CB-242)
- Subscribe once when all chosen issues reach a status (CB-243)
- Enumerate issues and inspect their recorded status timeline (CB-241)
- Include dependencies when filing an issue (CB-246)

### New

- **Import reviewed repository instructions.** Admins can preview a public GitHub repository's `SKILL.md` in Settings or through their socio, inspect its complete instructions and source, then install or explicitly update the reviewed revision. Imports pin the resolved commit, verify Git object identities, and retain the source file hash and available root license text. A preview belongs to its reviewing admin, expires after ten minutes and refuses to overwrite a skill changed since preview. Local edits retain their origin; rollback restores the selected revision's content and provenance. Only instructions are imported: referenced files, scripts, dependencies and declared tool permissions are not installed. Private repositories, arbitrary hosts and automatic updates are outside this increment. (CB-144, CB-248)
- **Inline charts in assistant replies.** Socios can format supplied data as a single-series line or bar chart with up to 100 points. Charts retain a normal Markdown summary and table, accessible labels and keyboard readouts; unknown values remain gaps. At most three charts render richly per message, and invalid or incomplete chart fences remain readable code. Formatting does not fetch or verify observations, infer missing history or supply a burndown data source. Chart data cannot execute HTML or JavaScript or fetch external resources. (CB-242)
- **One-shot issue subscriptions.** People can subscribe in Account → Notifications or ask a socio or connected agent to watch 1–20 explicit issue keys. One notice is recorded when all members match the chosen status after a future transition, including a recorded match recovered after restart. Existing matches produce no historical notice. Subscriptions belong to the current person, can be listed and canceled, and use their chosen notification channels and privacy settings. An in-app notice remains available under the existing visibility and retention rules. External delivery is bounded and best effort: saturation, failure or an interrupted attempt does not trigger an automatic retry, and a recorded notice is not proof of device delivery. Saved queries and recurring alerts are outside this increment. (CB-243)
- **Board enumeration and recorded status history.** Socios can list issues with paging, including closed issues, and socios and connected agents can read dated creation, import and status events in recorded sequence. Responses expose paging and completeness indicators. The timeline covers retained records only; it does not invent pre-import transitions, and live issue pages are not a frozen historical snapshot. (CB-241)
- **Dependencies when filing.** Socios and connected agents can supply structured `blockedBy` and `blocks` relationships when filing an issue, within the acting person's existing permissions. Filing and its relationships commit together, with attribution on the resulting history. Dispatch builders receive bounded dependency context as untrusted hints; this does not introduce dependency-based scheduling or grant extra tools. (CB-246)

### Changed

- **Keep imported instructions complete.** Imported descriptions support up to 2,000 characters and instructions up to 64,000; manual skill creation retains its existing limits. A skill that exceeds its share of the selected model's prompt budget is refused with an explanation, including when switching to a fallback model, instead of silently truncating its instructions. (CB-144, CB-248)
- **Keep the iPhone scrolling issue open.** This release does not resolve the reported vertical scrolling jank in the iPhone PWA. (CB-249)

### Upgrading

- **Update dispatch before the app.** Deploy the matching dispatch worker image before the app so it accepts the new dependency fields in builder requests. Keep the existing singleton app and stop-first update policy. Computer, supervisor, browser and apps-runtime images need no rebuild for these changes. (CB-246)
- **Keep a verified pre-upgrade database backup.** SQLite issues advances from 11 to 13 and chat skills from 2 to 3. Existing issue history and skill revisions are preserved. Older images refuse the newer schema versions, so rollback requires restoring the pre-upgrade database with the old image and deliberately recovering later writes; an image-only downgrade will not start. (CB-144, CB-248, CB-243, CB-246)

## v0.17.1 (2026-10-26)

Reduce unnecessary issue-board rendering during app refreshes and avoid page-scroll corrections outside text entry. The reported vertical scrolling jank in the iPhone PWA remains open; the v0.17.0 scrolling description has been corrected.

- Keep unrelated app refreshes from rendering the whole issue board (CB-249)
- Limit page-scroll correction to keyboard adjustments (CB-249)
- Correct the previous release’s mobile scrolling claim (CB-249)

### Changed

- **Keep the board out of unrelated refresh work.** The board reuses its rendered cards when unrelated app state changes. Issue changes, moving, voting and selection still update it. This reduces measured rendering work, but does not establish that the iPhone’s reported vertical jank is fixed. (CB-249)
- **Keep keyboard correction scoped to text entry.** Viewport handling corrects document scroll while a touch keyboard is in use and once when its height is cleared after blur. Ordinary browsing no longer triggers that document-scroll correction. (CB-249)
- **Correct v0.17.0’s description.** That release removed forced horizontal snapping and adjusted layout constraints. It did not resolve the reported vertical scrolling jank in the iPhone PWA. (CB-249)

## v0.17.0 (2026-10-26)

Manage Learning scopes directly and catch up daily analysis after downtime. Review complete schedule instructions and clearer issue cards. Mobile boards no longer force horizontal snap positions; vertical scrolling in the iPhone PWA still has reported jank and remains open.

- Manage Learning scopes and see what analysis needs before it can run (CB-245)
- Review complete instructions before approving a schedule (CB-244)
- Read full issue titles and summaries in chat (CB-247)
- Remove forced horizontal snapping on mobile boards (CB-249)

### New

- **Learning scope controls.** Admins can assign a socio to a new or existing scope and choose whether it uses that scope’s published skills directly from Learning. Changes apply to new conversations; existing evidence keeps its original scope. (CB-245)

### Fixed

- **Recover daily Learning analysis.** The daily check catches up after 02:00 server time when the server or shared model becomes available, keeps a persisted per-scope daily run check, and limits scheduled analysis concurrency. Learning explains missing shared-model configuration and finished-conversation evidence instead of offering ineffective manual runs. (CB-245)
- **Review complete schedule instructions.** Approval cards retain the entire supported 4,000-character schedule prompt and its line breaks before a person approves it. (CB-244)
- **Understand issues from chat.** Standalone issue cards wrap the full title and include a short plain-text description alongside the issue key and existing status, priority, kind and area indicators. (CB-247)
- **Remove forced mobile horizontal snapping.** The issue board no longer forces horizontal snap positions, and column layout constraints were adjusted for short screens. This did not resolve the reported vertical scrolling jank in the iPhone PWA; that problem remains open. (CB-249)

### Upgrading

- **App-only update.** Update the app image; existing supervisor, computer and worker images remain compatible. No schema migrations are added. Daily Learning catch-up uses the existing shared-model configuration and only scopes with new finished-conversation evidence. (CB-245)

## v0.16.0 (2026-10-26)

See resource usage and app OOM counts for each socio’s computer. Telegram acknowledges messages waiting behind a running answer and keeps messages from separate chats distinct.

- Inspect computer CPU, memory, disk and app OOM history (CB-197)
- Receive a Telegram receipt when a message waits for the current answer (CB-223)
- Keep Telegram messages from different chats separate across restarts (CB-240)

### New

- **Computer resource history.** Operations Health shows CPU, memory usage and limit, the computer’s volume space, and retained app OOM attempts for each socio in the selected period. Running computers are sampled alongside server resources; stopped computers stop producing samples. Missing readings remain explicit gaps. (CB-197)

### Fixed

- **Acknowledge waiting Telegram messages.** A linked person’s message received during a running turn gets a quiet reply saying it is queued. The receipt does not enter the model’s conversation, and a failed receipt does not block the queued message. (CB-223)
- **Separate Telegram chat identities.** Message deduplication includes the verified bot and conversation, so chats that reuse a Telegram message number no longer suppress one another. Private, server-signed ingress records prevent rejected retries from entering the next turn after a restart. (CB-240)
- **Revoke access after an observed computer stop.** Authoritative stop observations from resource sampling revoke that computer’s development app and job leases. Supervisor failures and stale observations from before a fresh start do not revoke current leases; promoted apps and other computers retain access. (CB-197)

### Upgrading

- **Update the app and supervisor images together.** Deploy the new supervisor before the app. Existing computer images and containers need no rebuild or recreation; dispatch, browser and apps-runtime images remain unchanged. (CB-197)
- **Allow the first Telegram transition to settle.** For each bot’s first upgraded start, the adapter keeps legacy deduplication for 300,001 milliseconds while recording durable signed ingress. It then uses conversation-scoped identities. The private proof key and transition timestamp persist across ordinary restarts; invalid established proof state fails closed. (CB-240)
- **Keep a verified pre-upgrade database backup.** SQLite operations advances from 2 to 3 and apps from 4 to 5. Existing server resource rows retain their history in the server scope. Older images refuse the new schema versions, so rollback requires restoring the pre-upgrade database with the old image and deliberately recovering later writes. An image-only downgrade will not start. (CB-197, CB-240)

## v0.15.0 (2026-10-25)

See server resource history and missing measurements in Operations Health. Admins can choose how long to keep operational history, with every policy change recorded.

- Inspect server memory, CPU, storage and collection gaps (CB-193)
- Manage retention with audited overrides and server defaults (CB-193)
- Keep operational history longer by default (CB-193)

### New

- **Server resource history.** Operations Health collects process memory and CPU, system load and memory, data-volume space, database pages and WAL size every five minutes, with hourly aggregates. Daily readings add userdata and dataset/file/media sizes. Collection gaps distinguish missing or stale measurements. Incomplete bounded directory scans report unavailable totals instead of partial sizes. (CB-193)
- **Audited retention settings.** Admins and operators can set sampling and retention in Operations Settings, explicitly keep history with 0, or return to environment defaults. Override changes are audited, repeated identical saves are no-ops, and an audit failure rolls the setting back. (CB-193)

### Changed

- **Keep history by default.** Daily page-use aggregates, notification deliveries and resource measurements now default to 400 days. Daily search aggregates, notification records, in-app notices and derived analytics facts/hourly rollups default to no pruning. Independent delivery and notice retention survives parent-notification pruning; raw agent runs are never pruned. Analytics rollups depend on retained derived facts. Longer retention can increase stored operational history. (CB-193)

### Upgrading

- **Update the app and any separate analytics process together.** Child analytics follows its app image automatically. Computer, supervisor, dispatch, browser and apps-runtime images need no rebuild for this change. Explicit saved or environment overrides remain in force. (CB-193)
- **Keep a verified pre-upgrade database backup.** SQLite module versions advance from pages 8 to 9, notifications 1 to 2 and operations 1 to 2. Older images refuse these newer module versions. Rollback therefore requires restoring the pre-upgrade database with the old image and deliberately recovering any later writes; an image-only downgrade will not start. (CB-193)

## v0.14.1 (2026-10-25)

Approval controls fit narrow phone screens even when socios have long names.

- Use approval filters and policies with long socio names on phones (CB-220)

### Fixed

- **Keep Approvals within the available width.** The socio filter shrinks within its card, and policy controls stack on narrow screens while staying side by side on desktop. (CB-220)

### Upgrading

- **Rebuild the app image.** Infrastructure and computer images, settings and database schema remain unchanged. (CB-220)

## v0.14.0 (2026-10-25)

Ask your socio to create and update workspace chat skills. Operations health also fits phone screens when long job titles appear, and Settings loads cleanly across time zones.

- Manage workspace chat skills from an admin conversation (CB-231)
- Keep long Operations health rows within phone screens (CB-220)
- Load Settings consistently before showing local timestamps (CB-220)

### New

- **Manage workspace skills in chat.** Socios can list available skills, and admins and operators can read, create and edit workspace skills through their conversations. Changes keep the same attributed revision history as Settings. Built-in skills remain protected, and permissions are checked again when each tool runs, including account deactivation during a turn. (CB-231)

### Fixed

- **Read populated Operations health on phones.** Long run titles and the shared schedule, bar and coverage rows now shrink within the available width on narrow screens. (CB-220)

- **Load Settings across time zones.** Backup and restore status timestamps use the same UTC text on the server and the first browser render, then switch to the reader’s local time without hydration errors. (CB-220)

### Upgrading

- **Rebuild the app image.** Computer, supervisor, dispatch and apps runtime images remain unchanged. No database migration or new setting is required. (CB-231)

## v0.13.2 (2026-10-25)

Stopping a socio’s computer now immediately ends the data access granted to its development apps and jobs. Promoted apps keep running independently. Workspace settings and Data tabs also fit narrow phone screens.

- End development app and job data access when their computer stops (CB-226)
- Run TypeScript jobs and Bun package scripts in private computer homes (CB-226)
- Use workspace branding controls and every Data tab on narrow phones (CB-220)

### Fixed

- **Private computer compatibility:** TypeScript jobs execute their approved entry directly, and Bun package scripts work in private homes. Each home, its tokens and the principal registry retain their private permissions. (CB-226)
- **Phone layouts:** branding actions wrap, all six Data tabs remain reachable, and workspace section grids stay inside 320 px and 390 px viewports. (CB-220)
- **Stop-time data leases:** stopping a computer, or observing it stopped, revokes command and job tokens plus development apps’ tokens and connections. Restarting an app issues a fresh lease. Promoted workspace apps and other socios retain their own access. (CB-226)

### Upgrading

- Rebuild the computer image and point the supervisor at `company-brain-computer:b6932d3-isolated-v2`. Replace existing computers while retaining their browser, shared and private volumes; the credential alias stays unchanged. No database migration is needed. (CB-226)

## v0.13.1 (2026-10-25)

Chat notices now follow the model selected for that conversation or socio. A working selected model stays usable when the automatic workspace default is unavailable.

- Use a selected model without a false no-model warning (CB-236)

### Fixed

- **Effective chat model:** the availability notice follows the conversation override, socio default and automatic fallback in that order, including live picker changes. New chats honor a working socio default; unavailable explicit choices show the relevant warning after options load. (CB-236)

## v0.13.0 (2026-10-25)

Commands and files on a shared socio computer are now private to the person using it. Apps and jobs keep separate credentials, while shared files remain available explicitly.

- Keep other people’s commands out of your private files and command tokens (CB-227)
- Share files deliberately through the shared folder (CB-227)
- Run apps and jobs with their own private credentials (CB-227)

### Breaking

- **Computer commands run without root:** each person, app and job gets a separate Linux identity and private home. Existing workspace files remain under `shared/`; system package installation from commands is no longer available. Development app source belongs in `shared/`, with its start command relative to that folder. (CB-227)

### Fixed

- **Concurrent command isolation:** another person’s command cannot read private run files or process environments. App credentials are private to the app, and authorized app logs are read through `app_logs`. (CB-224, CB-226, CB-227)

### Upgrading

- Rebuild and deploy the isolated computer and supervisor images before the application. Existing computers are replaced while retaining browser profiles and the shared workspace; a third volume retains private homes and the UID registry. Back up and restore that private volume as a unit. Old computer images are refused for shell and file work. No application database migration is needed. (CB-227)

## v0.12.1 (2026-10-25)

The workspace sidebar now shows the running server version beneath your workspace name.

- See the running server release tag beside your workspace branding (CB-235)

### Changed

- **Server version beneath the workspace name (CB-235).** The sidebar shows the running server release tag, such as v0.12.1, where the hosting subtitle used to be. It comes from server release metadata and follows deployments while preserving the client's name and logo.

## v0.12.0 (2026-10-25)

See dictation as you speak and manage the files and tables your team shares with its socios. Workspace pages use a consistent layout, and messages keep the right sender across queued, voice and Telegram turns.

- Browse and clean up company socios’ shared data, with attribution and retention controls (CB-229)
- Preview live dictation while speaking (CB-222)
- Use consistent page layouts across the workspace (CB-220)
- Preserve the sender of deferred and queued messages (CB-228)

### New

- **Manage what company socios keep together (CB-229).** Data → Shared with socios lists shared files and tables, their sizes, and who added or changed them when the audit records it. People who have used the socio, plus admins, can download files, browse tables and delete files, tables or individual rows. Deletions affect everyone using that socio and preserve a recovery copy; personal data stays private. Company computer commands can delete files in their own shared area; personal, job and promoted-app tokens cannot. Operations → Knowledge shows admins each shared area's storage. Settings → Limits can expire shared files and datasets after a chosen period without changes; the default is 0, keeping them until someone deletes them.
- **Dictation shows the words as you speak (CB-222).** With "On our server" dictation and a transcription server that streams, such as socio-voice, the words appear above the text box while you talk, as a preview. When you press Done, the whole recording is transcribed, as it is today, and that text goes into your message to edit and send as before (about half a second later; the preview stays meanwhile, marked "Finishing…"). If that fails, the streamed text is used instead. The audio streams through Socio, which passes it to the server's realtime socket at its URL plus `/v1/realtime` with the server's key, so the key never reaches the browser: only over wss (or to this machine), only to that URL, never across a redirect. A session lasts at most two minutes, one per person at a time, and the audio is not stored here (on Cancel, what was said so far has already gone to the transcription server). If the stream can't start or drops, there is no preview, and Done sends the recording all the same, once; OpenAI's URL and servers without the socket record, then send, as today. Admins choose Automatic, On or Off under Settings → General → Transcription → Live text (`VOICE_TRANSCRIBE_STREAMING`). It works in Chrome; it is designed for Safari on iPhone, pending a check on a device. No migration.

### Changed

- **Workspace pages use the Issues page's layout (CB-220).** Data, Media, Memories, Approvals, Apps, Schedules, Activity, Learning, Runs, Socios, Connected agents, a Space's pages, Settings, Operations and the release notes now start like Issues: the module's tile, the title with a line under it and the page's buttons at the right, across the page's whole width, with the content below starting at the same left edge instead of in a centered column. Settings and Operations keep their section nav as a rail at the left, which stays in view as the section scrolls; on a phone its entries wrap in rows above the section instead of scrolling sideways. Lists, tables and dashboards use the width; settings cards stop at a width where forms still read well, and the release notes, a schedule, an approval request and a chat opened from Operations keep a comfortable line length. Home, chats, a page you're writing, the connect screen and Not found keep their layout. Nothing else changes: the same addresses, data and controls.

### Fixed

- **Every message keeps the person who sent it (CB-228).** Queued and steering messages, voice compute requests and Telegram topic messages now carry their original sender into stored history and Operations attribution. A topic message deferred while Socio was paused is not credited to the next speaker. Sending a new message also closes an unanswered page review as skipped, keeping each tool result next to its call; a late answer cannot break subsequent turns.
- **The Access log names what a view was narrowed to.** In Operations → Access log, an entry opened with a socio, person or Space filter showed its raw id ("socio d0b7469d-3f44-…"). It now shows the socio's, person's or Space's name, as the entry's subject does, and the start of the id once that socio, person or Space is gone; so does an entry about one that is gone.

### Upgrading

- **Shared-area audit migration (CB-229).** The data module moves to schema 9. Back up the database and user data before updating. A rollback to an older image requires restoring the matching pre-migration database. No existing data expires by default; `DATA_SHARED_RETENTION_DAYS` or the saved admin limit enables shared-area retention.
- **Rebuild the app, dispatch and apps-runtime images from this release.** Live dictation adds the WebSocket dependency to the lockfile; the dispatch worker checks dependencies against its image.

## v0.11.0 (2026-10-25)

Messages keep the sender who actually sent them, and queued attachments survive a reload. Operators can give a client workspace its own name and logo, while shared-computer apps and jobs no longer inherit a person's private data access.

- Queue messages and files while a socio answers, including after reloading (CB-223)
- Web messages carry the signed-in sender and cannot rewrite history (CB-225)
- Shared computers use restricted data tokens for commands, apps and jobs (CB-224, CB-226)
- Use a client's logo and workspace name in navigation and sign-in (CB-233)
- Connected-agent consent stays readable when a client logo is unavailable (CB-234)

### New

- **Give a client workspace its own name and logo (CB-233).** Operators can save a display name and upload a PNG, JPEG or WebP logo in Settings → Workspace → General. Navigation and sign-in use that identity, and the sidebar no longer shows a hosting sub-label. Deployment defaults can be supplied with `BRAND_NAME` and `BRAND_LOGO`; saved operator choices override them and can be reset. Members and admins cannot change branding.
- **You can queue messages while a socio is answering again, with files too, and after a reload (CB-223).** With an attachment in the message box, the queue button stayed disabled while a turn ran, and the reason was only in a tooltip that a phone never shows, so it looked as if queueing had stopped working. A message with attachments now queues like any other, on a computer and on a phone, and shows as queued with its files. Words queued on their own still reach the socio after its current step. A message with attachments, and anything queued after it, waits for the reply to finish and then goes as the next message, in order, so the socio reads the files just as it reads files you send between replies. Only your own files can be queued, either uploaded in this chat or not yet sent anywhere. While it waits you can edit a queued message down to just its files, or take a file off it. Files waiting in the queue are no longer deleted by the daily cleanup of unsent attachments, for example while Socio is paused; a file whose queued message you cancel is cleaned up as usual. A chat opened or reloaded while a turn runs now shows the turn running, with Stop and Queue, where before it showed only a disabled Send until the reply ended. Whenever the message box can't send or queue what you wrote, the reason now shows as text beside it, such as files still uploading, the chat still connecting, or Socio paused.

### Fixed

- **Development apps and jobs on a company socio's computer no longer inherit their owner's private data access (CB-226).** Their tokens now reach the socio's shared scratch area and can read granted datasets shared with a Space. The data API checks this restriction on every request, including a token created before the restriction. Personal socios and isolated promoted-app grants keep their existing access. This is a scope restriction: operating-system process and credential isolation remains separate work in CB-227.
- **An unavailable connected-agent logo has a neutral fallback (CB-234).** Consent still shows the client's name, trust warning, requested scopes and approval controls when a remote image is blocked or cannot load. This does not enable external image hosts in the content policy.
- **A web chat message is always from the person who sent it (CB-225).** A crafted request could say a message was from someone else, or add an answer, a result or a system message as if the socio had written them. That wrong sender then reached the socio's speaker labels, the admin transcript and the Operations figures. Now the server marks each message with the person signed in, whatever the request says, and keeps only what is new from them: their messages, and the answer to a page review that is waiting. What the conversation already holds always comes from what Socio stored, so a request can't rewrite it either. A message that claims to be a voice call's receipt is refused. Instructions or state that a request sends beside its messages no longer reach the socio either, and the unused suggestions route is closed. Telegram messages are marked the same way, from the linked person.
- **A command on a socio's computer no longer leaves its data token where others can read it, and on a company socio it can't reach a person's data (CB-224).** Each command on a socio's computer used to write the data token of the person it ran for to `.socio/data.env` in the computer's workspace and leave it there, valid for up to an hour after that person's last command. A company socio's computer is shared by everyone who uses that socio, so another person's turn could have read it. Each command now gets a token of its own, revoked when the command returns, in a file that the command deletes before anything else runs. Commands running at the same time on one computer still aren't isolated from each other, so on a company socio that token now reaches only the socio's shared dataset and folder, which everyone who uses the socio can see, and can read datasets shared with a Space; a person's own scratch dataset, folder and private data answer as if they didn't exist. To hand a file to a company socio's computer, the socio copies it to `shared/`. For a person's own data, use the data tools in the chat or a personal socio. The computer file tools refuse token files under `.socio/` and leave them out of listings, and data tokens are redacted from what a computer sends back. On start, the app deletes old token files from running computers; tokens written before this release ended when the app restarted. Mini app tokens (CB-226) and job tokens on a shared computer still act for their owner, and running each person's commands as their own user is CB-227.

### Upgrading

- **Company-computer data access is narrower (CB-226).** Development apps or jobs that used a person's private datasets must use a personal socio or an isolated promoted app with explicit grants. The shared computer can use its socio-owned scratch dataset and read Space-shared datasets.
- **One migration, chat 7, rebuilds the queued-messages table (instant).** An older image refuses the migrated database, so roll back by restoring the pre-deploy backup.

## v0.10.0 (2026-10-22)

Admins get Operations, a dashboard of how Socio is used: activity, value, knowledge, reliability, health and an access log of who viewed whose data. Under the hood, schedules, media, model settings and integrations move to the new storage layer, and the images run Node 24.22.1 with pnpm.

- Operations: a dashboard for admins (CB-184)
- Activity, Value, Knowledge, Capabilities, Reliability and Health (CB-189 to CB-192)
- An access log of who opened whose data (CB-188)
- A key for a self-hosted transcription server (CB-204)
- Long page titles wrap and HTML quotes show as quotes (CB-201, CB-202)

### New

- **Operations, a dashboard for admins (CB-184).** Admins and operators find Operations at the bottom of the sidebar, at /operations: Overview with its tiles (turns, failed turns, active people, messages, chats and tokens, each against the period before), a chart and the turns in the range, plus places for Activity, Value, Knowledge, Reliability, Capabilities, Health, Cost and the Access log, which later releases fill in. A range bar picks 24 hours to all time or custom days, how charts cut them, and shows the filters a click set (a socio, a person, a Space, a source); all of it is in the address, so a link opens the same view for another admin, and Back goes to the view before. Lists load more as you scroll, with a Load more button too, and no page numbers. Days start in one reporting time zone for the whole workspace, UTC unless an admin picks another in Operations → Settings (`OPS_TIME_ZONE` sets the server's). Members don't see it, and the server refuses its API to them. Until the analytics store is running, Overview says so instead of showing numbers.
- **Each turn now records what the Operations dashboard will need (CB-185).** A turn's trace keeps when its request reached the server (so its queue time is known, including the time a Telegram message waits behind its chat's running turn, but not the time an earlier message sat refused while its sender was unlinked or Socio was paused), who or what started it (the person who sent it, a schedule, a dispatch run or Socio itself) and who wrote each message it added, person or socio, so chats with several people and socios can be counted per person. Each model round says what it showed of the model's reasoning: a provider's summary (ChatGPT plans), the model's raw thinking (self-hosted models), reasoning that was counted but not shown, or none, so reasoning is only ever compared within one kind; a turn's kind leaves out its rounds without any reasoning, such as a quick tool step. The page, data, app, schedule and goal tools now give their errors a code, such as `http_404`, that the trace keeps, and a permission error counts as refused. Each scheduled task's run keeps when it came due, so late runs can be seen. Nothing changes on screen, and the socios' system prompt is unchanged. One migration, schedule-tasks 2, adds the due time to task runs; runs from before have none.
- **An analytics store for the Operations dashboard (CB-186).** Operations will read its numbers from a DuckDB file of data copied from the database, `analytics/ops.duckdb` next to it, kept by a process of its own so dashboard queries never slow a chat. By default the app starts that process itself (`OPS_ANALYTICS_MODE=child`); in the stack it can run as its own one-replica `socio-analytics` service, which the app reaches over the internal network with a shared secret (`service`, see docs/OPERATIONS-ANALYTICS.md); `off` runs none. DuckDB never loads extensions, reaches the network or opens other files, and reads the database read-only through Node, never through its own SQLite. The file holds nothing that isn't in the database, so when it is missing, damaged or from another version it is rebuilt from the database. Meanwhile Operations says it is rebuilding and how far it has got: a file from another version (after an upgrade) is never asked, and only an admin's rebuild of a current file keeps answering from it. Its memory (512 MB) and threads (2) come from `OPS_ANALYTICS_MEMORY_MB` and `OPS_ANALYTICS_THREADS`, under what an admin saves. The app image grows by about 94 MB; nothing changes on screen yet, and there is no migration.
- **The analytics store now copies the turns in (CB-187).** The analytics process reads each turn, the messages it added with who wrote them, and its tool calls from the database into its own file, every minute and soon after each turn ends, in short read-only batches that never hold up a chat or the database's writes. It carries on where it stopped after downtime, reading again any turn still running until it ends, and reading something twice changes nothing. Chats with several people and several socios are kept as they are: turns that recorded who started them and wrote each message are credited exactly, older ones to the chat's owner (a team for a shared Telegram topic). Where turns come from is an open list that modules add to (Telegram does), and a source nobody listed still shows under its own name. Hourly and daily totals are kept in the reporting time zone (UTC unless an admin picks another) and cut again from the turns when it changes; hourly totals are kept 30 days (`OPS_HOURLY_DAYS`) and everything else as long as the database keeps the turns (`OPS_FACT_DAYS`, 0). Operations → Overview now shows real numbers from it: its tiles, chart and list of turns, with "Data as of"; with `OPS_ANALYTICS_MODE=off` it still says analytics isn't running. While the store rebuilds after an upgrade, Operations shows how far it has got instead of numbers. At 50,000 turns a rebuild takes about 20 seconds and answers come in under 100 ms. There is no migration.
- **Admins can read any chat from Operations, and every look is on the record (CB-188).** Each turn in Overview's list has Open chat, which shows that chat read-only for an admin, whoever's it is, newest turns first with earlier ones on request; in a Telegram team topic each message names the person who wrote it. Each time an admin opens a chat, the trace of another person's turn (in Runs, or a failure's in Reliability), a list of a person's, a socio's or the workspace's turns, or another section's rows about people (Reliability's recent failures; Health's tokens by person, schedules and long runs; Activity's and Value's people, socios, chats and sessions, and either page narrowed to one person; Knowledge's datasets), the server writes who looked, at what, when, from which page and with which filters to the new Operations → Access log, which every admin sees in full, their own entries too, loading more as it scrolls. A list is written once per admin and filters every 15 minutes, so scrolling adds nothing; opening a chat or a trace is written every time. Nothing can change or remove an entry, the person whose chat was read isn't told, and a view that can't be written isn't shown. Members and service keys are refused. One migration, operations 1, adds the log.
- **Operations → Reliability shows what fails and why (CB-189).** Every failed turn and tool call is now sorted into one of nine categories by rules over the codes it recorded: Permissions and approvals, Quotas and limits, Not available or not set up, Model provider, Other external services, Invalid input, Runtime error, Unclassified (generic codes the rules can't tell apart, shown on their own) and Stopped, which isn't a failure. The page shows the failure rate against the period before, interrupted turns (the server stopped mid-turn) counted apart, retries and fallbacks to the shared model, the failure rate over the range for every failure or one category, each category's share, where failures happen (tools with their p50 and p95 call times, error codes, socios, models, sources), recurring friction (the same failure for 3 or more people, or 5 or more times for one person, in the last 7 days), and the recent failures, loading more as you scroll; opening one shows its turn's trace, names, times and codes only. A category or a tool narrows that list through the address, so the view can be shared. The board's reporting and resolution speed (items filed and closed, median and 90th-percentile time to close, open at the end of the range) is there too. The analytics store rebuilds once to add the categories; a later change to the rules re-sorts the stored codes without a rebuild.
- **Operations → Health (CB-192).** Health shows how long people wait and whether background work keeps up, for the range and filters above: a model's time to first output and tool call times (by model and by tool), how long turns and jobs wait in their queues, how long a job's computer takes to wake, and how late scheduled runs start, as p50 and p95 with a p95 chart over the range. Tokens are broken down by model, socio, person and reasoning kind; each kind is counted on its own, reasoning tokens only where the model reported them, and turns that didn't record a kind show as Unknown. Schedules that are failing, paused or overdue, late or failed runs and long runs (with their dead items) come in lists that load more as you scroll, beside counts of goals that are active, stalled, done or canceled. Collection coverage says how much of the range records each signal, such as runs from before due times were kept. Backups, the continuous copy, the restore drill, this month's dispatch spend against its cap and the analytics process are read live, so they show even while analytics is down or rebuilding, and each copy into the analytics store says when it last ran, marked stale when it falls behind. The analytics store is rebuilt once to add job runs, scheduled runs, schedules, goals, long runs and model rounds; until it swaps in, Health says Rebuilding instead of showing its numbers. There is no migration.
- **Operations → Activity and Value (CB-190).** Activity shows how many people work with socios and how often: active and returning people, stickiness (daily people over the people of the last 7 days), sessions, chats and messages per session, each against the period before, with a chart; the channels people and automation use, kept apart by the source registry; how many chats have several people or several socios; tool calls by capability; and pages made and edited in each Space by people and by socios (a page a socio's tool made, or its draft a person approved, is the socio's; a chat a person saved as a page is theirs). Value shows how people's sessions ended (completed, answered or abandoned, by the design's definitions: completed needs a thumbs up, an approval carried out, a page the socio wrote or a memory kept within a day), chats resumed, the approvals funnel per capability and how many answers got a reaction. Both list people, socios, chats and sessions, last active first and loading more as you scroll; a name narrows the page to that person or socio, and a chat or session links to its transcript. A session ends after 30 minutes without a message, an admin setting in Operations → Settings over `OPS_SESSION_GAP_MINUTES`; sessions are worked out from the messages each time, so a new gap or time zone applies to every range at once. The analytics store now also copies approvals, reactions, page writes and chats' memories (the store rebuilds once).
- **Operations shows Knowledge and Capabilities (CB-191).** Knowledge has each Space's pages (how many, how long, created and edited in the range, and which have gone stale: nobody edited or used them for 90 days), with the pages stalest first; page search counts and times; who did what with datasets, and what was denied; the datasets largest first; what is stored (datasets, their row history, files, chat attachments, app versions and the database, with chat history), now and over the range; and the data space limits in force beside how full they are. Capabilities lists every socio tool by the feature that gives it and the capability that declares it, with its calls in the range, and flags the gaps: tools socios can't discover because no capability declares them, and declared tools this deployment doesn't give. It also lists what socios asked for and couldn't do. Each dataset's sizes are now kept per day (data migration 8) so they can be shown over time, and two new indexes let the analytics process read pages and dataset access without slowing the app (pages migration 8).
- **A key for your own transcription server (CB-204).** An admin can now set a key for the transcription server in Settings → General → Transcription, so a self-hosted speech-to-text server such as `https://stt.example.test` no longer has to accept audio from anyone. The key is sealed under the data key and never reaches the browser: the card shows only whether one is set, with Replace key and Clear key, and password managers aren't offered the field. It is sent only to the URL it was set for, as a bearer token, never to OpenAI unless that is the URL, and never across a redirect, which is refused and reported as such. Saving a new URL clears it, so set it again for the new server; a key from a tab that still shows an older URL is refused. If `VOICE_TRANSCRIBE_URL` changes later, the key stays with the old URL and isn't sent. Any key, this one or `VOICE_TRANSCRIBE_API_KEY` (still the server's default, also as a `_FILE` secret), now goes only over https or to this machine: with a key for a plain-http URL to another machine, server dictation there is off, the server warns at start, and the card and the error say what to change, where before the key went in the clear. One migration, core 7, adds the table the key is kept in.

### Changed

- **The repository uses pnpm (CB-183).** Dependencies install with pnpm 10 from pnpm-lock.yaml, which replaces package-lock.json with the same versions. package.json names the pnpm to use (`packageManager`, which corepack reads) and the Node and pnpm it needs (`engines`: Node 24.22.1 or later within 24, pnpm 10.15 or later within 10; `.nvmrc` and `.node-version` name Node 24.22.1), and an install on any other stops at once. The images, CI and the dispatch worker's gate install and run with pnpm, and `pnpm run release` bumps only package.json. Commands are now `pnpm install --frozen-lockfile`, `pnpm run dev`, `pnpm test` and so on (docs/SETUP.md). Nothing changes in the app.

### Fixed

- **A long page title now wraps instead of being cut off on a phone (CB-202).** A title like "Hugging Face Hub OpenUSD support — post and DFM analysis" showed as "Hugging Face Hub Ope" at the right edge of the page editor on a narrow screen. The title now wraps onto more lines and the field grows with it, with no sideways scroll; the header's breadcrumb still shortens it to one line. It still behaves as a one-line title: Enter moves to the page, and pasted line breaks become spaces. On a wide screen nothing changes.
- **A quote written as HTML now shows as a quote on a page (CB-201).** A page with a `<blockquote>` (and `<br>`) from a socio showed the tags as text and opened only in Markdown source. It now opens in the visual editor with a proper quote block, keeping links, emphasis, line breaks and nested quotes, and the draft review card shows it as a quote too. Nothing is rewritten until you edit the page; then the quote is saved as `>` lines. Other HTML, such as scripts, iframes, styles or tags with attributes, is still never shown or run, and such a page still opens in source mode. Socios are now told to write quotes as Markdown, and a `<blockquote>` they write is saved as Markdown.

### Upgrading

- **The images move to Node 24.22.1, the latest LTS (CB-183).** Every image built from this repository (app, browser, dispatch, apps runtime) and CI's image now use `node:24.22.1-bookworm-slim`, pinned by digest, instead of 24.21.0; rebuild them all from the release's tag. In a checkout, use Node 24.22.1 (`nvm use` reads `.nvmrc`): package.json's engines now ask for it, and an older Node fails the install.
- **Rebuild the app and dispatch images in the same release (CB-183).** Build the app, dispatch and apps images from the release's tag (`--only app,dispatch,apps`) and deploy them together. The images now install with pnpm, and the dispatch worker checks pnpm-lock.yaml, which an older dispatch image doesn't have: an older worker refuses every run of the new code. In a checkout, run `corepack enable pnpm`, remove node_modules, then `pnpm install --frozen-lockfile`.

## v0.9.0 (2026-10-22)

Under the hood: schedules and jobs, media, model settings and integrations move to the new storage layer. Deleting a conversation is now all-or-nothing, and conversation titles never save after shutdown. Nothing else should look different.

- Schedules, jobs and goals on the new storage layer (CB-110)
- Media, model settings and integrations on it too (CB-110)
- Deleting a conversation is all-or-nothing (CB-110)

### Changed

- **Schedules, goals and jobs moved onto the new storage layer (CB-110).** Scheduled tasks and their runs and history, the conversation each schedule runs in, goals and their comments, jobs with their versions and runs, and jobs that run until done with their items and set-aside items are now read and written through the Scheduling context's own repositories on the same data layer as the board. Each change is one short write transaction that waits its turn behind another in progress: a job's start, a run's status, a goal with its schedule, and a long run's progress. Deleting a conversation now hides it and stamps its scheduled tasks in one transaction, so a failure leaves all of them as they were instead of hiding the tasks alone. Nothing changes on screen. One baseline migration, schedule-tasks 1, is adopted over the tasks tables as they are, with no data change.
- **Attachments and media folders moved onto the new storage layer (CB-110).** Chat attachments (including Telegram files and socios' screenshots) and the Media page's empty folders are now read and written through Media's own repositories on the same data layer as the board, and Media asks your data space for files instead of reading its tables. Binding a message's attachments, adding a screenshot, removing an unsent attachment and the hourly clean-up now wait their turn behind another change in progress instead of landing inside it, and a folder rename still moves its files, empty folders and folder grants together or not at all. Storage, image limits, who can see what and what you see are unchanged. No migration.
- **Model settings moved onto the new storage layer (CB-110).** Shared model backends, the default backend, the subscriptions people may connect and their models, each person's own connections and the response times behind the wait estimates are now read and written through the same data layer as the board, with the reads every turn makes prepared once. Adding or removing a backend, saving the model settings and the first start's backend from the environment are each one transaction, and a refreshed sign-in is saved only while the person is still connected. Keys stay sealed and never leave the server; the model picker, the fallback to the shared model and retries are unchanged. No migration.
- **Telegram links, web reads, computers and custom domains moved onto the new storage layer (CB-110).** Telegram account links and their one-time codes, Telegram conversations and group members, each socio's web identity and web-read audit, computer permissions and audit, and the custom domains' hostnames and operations are now read and written through the same data layer as the board. A Telegram conversation's new chat is created and bound in one transaction, so two messages at once can't both create it; a code is still redeemed only once and expires after ten minutes. Setting a socio's web identity saves it with its audit line in one transaction, and computer and web audit lines still wait behind another change without holding up the action. Their migrations moved, unchanged, into one place; there is no new migration and nothing changes on screen.

### Fixed

- **A conversation's automatic title no longer outlives a shutdown (CB-110).** Stopping the server now cancels a title still being asked for and waits for it, so the last conversation's title request never reaches the model, or saves a title, after the data is closed. Titles asked for while the server runs are unchanged.

## v0.8.0 (2026-10-22)

Under the hood: the board, memories, approvals, dispatch and notifications move to a new storage layer that keeps writes from colliding when a socio does several things at once. Nothing should look different.

- New storage layer for the board (CB-110)
- Memories, approvals, dispatch and notifications on it too (CB-110)
- Parallel socio actions can't undo each other's writes (CB-110)

### Changed

- **The Improvements board has a new storage layer under it (CB-110).** The board's issues, comments, files, history, votes, triage, socio requests and the record of what socios and connected agents did are now read and written through one data layer (Drizzle ORM on the same SQLite database), with every change made in one short write transaction and anything that reacts to it (triage, dispatch) run only after it is saved. A socio request's "done" or "won't fix" notice to the people who asked is now written in its own transaction just after the status change is saved, rather than in the same one: if saving the notice failed, the status change would stay and the notice would be missing, where before neither would have been saved. The app's other writes on the same database (settings, schedules, goals, approvals, pages, profiles, memories, your data space, notifications, Telegram links, dispatch runs, job runs, skill sessions, queued chat messages, mini app deletions, learning analysis, and the computer and web audit records) now wait their turn behind a board change in progress instead of running in the middle of it, so a socio filing an issue while it creates a page, saves a memory or sets up a schedule in the same step no longer fails with "cannot start a transaction within a transaction", and a board change that fails can no longer take another tool's change with it. Nothing changes on screen. One migration, issues 11, gives each issue history row its own order number, filled in for existing rows, so history and connected agents' change feeds keep their order without relying on SQLite's internal row ids.
- **Memories, profiles and time zone notes are on the new storage layer too (CB-110).** A person's memories, their profile and the notes of a detected time zone that moved are now read and written through the same data layer as the board, each change in one short write transaction: a socio proposing a memory checks for the same words and saves it in one step, so two at once can no longer both save it. They are their own part of the database now, with a baseline migration, memories 1, that is adopted over the tables as they are, with no data change. Nothing changes on screen.
- **Approvals moved onto the new storage layer (CB-110).** Approval requests, decisions, auto reviews, policies, guidance, the approval audit and the notes a socio carries on with are now read and written through the same data layer as the Improvements board, each change in one short write transaction, and the admins' socio activity reads the approval audit through the approvals service. Deciding, undoing, changing a policy or your guidance, a deleted socio's cleanup and how a socio carried on after a decision now wait their turn behind another change in progress, as requests already did, instead of failing or landing inside it. Nothing changes on screen, and there is no migration.
- **Dispatch moves onto the new storage layer (CB-110).** Dispatch runs, their logs, executor positions, the "Agent active" switch and the GitHub publishing settings are now read and written through dispatch's own repositories on the same data layer as the board, and each run's issue number and title still come from the board. A run's start, usage and end are each saved as one transaction, and a GitHub connect step can only be used once even when two callbacks race. Nothing changes on screen, and there is no migration.
- **Notifications moved onto the new storage layer (CB-110).** Notifications, where each one went, in-app notices, notification images, push subscriptions and the push key are now read and written through the same data layer as the board. A socio's notification, its image and its in-app notice are saved in one transaction together with the check of today's limits, even when it has to wait behind another change, and the hourly clean-up of old notifications now runs as one transaction. Delivery to devices and Telegram, the daily limits, private mode and what you see are unchanged. No migration.

### Fixed

- **Release notes test no longer breaks on every release (CB-165, CB-178).** It keeps the history up to v0.6.1 as a fixed tail, checks the newest release against package.json, and cuts its trial release from a copy with its own Unreleased section. `npm run release` now runs it before committing and undoes the release if it fails.

## v0.7.0 (2026-10-22)

Socio now has version numbers, release notes and a What's new feed, says socio everywhere, and keeps what you queue when you press Stop. Asking a socio to remember something about you saves it right away.

- Release notes and What's new (CB-166, CB-168)
- Socio wording everywhere (CB-163)
- A socio's card on Home opens its home page (CB-167)
- Stop keeps your queued messages (CB-170)
- Remember something about yourself without an approval card (CB-172)

### New

- **Socio has version numbers (CB-165).** Every update is now a release with a version, a date, a short summary and its highlights, starting with the first release as v0.1.0; each update since has its own, up to v0.6.1. Settings shows the version you are on, with its commit, and `/healthz` says the version too. `npm run release` cuts the next release: it works out the version from Unreleased (anything new makes a minor release, only changes and fixes a patch; a breaking change makes a major one, but while Socio is before 1.0 a minor one, and 1.0 itself comes only when asked for with `--major --yes`), moves the notes under it with its summary and highlights, bumps package.json, commits and tags it, and never pushes. See "Cut a release" in deployment/portainer/README.md.
- **Release notes in the app (CB-168).** **Release notes** in the account menu, and the version under Settings, open a page with every release, newest first: its version, date, summary and highlights, and its full notes, with each issue key linking to its issue. `/releases/v0.5.0` opens at that release. It works on a phone and in dark mode.
- **"Remember that" about yourself saves at once (CB-172).** Ask your socio to remember something about yourself ("remember I prefer metric units") and it is saved right away, with no approval to give; the reply says so with a link to **Memories**, where it shows as yours ("You asked Mingo to remember it in Planning") and you edit or forget it as any other. What a socio infers, or anything about other people, still waits for your approval. A socio can't skip approval on its own: your own message must ask, in a chat of yours, in a few words of your own, about you and no one else (no one named or close to you, such as "Bob is…" or "my wife…"), in English or Spanish. Text you quote, fence, or ask to have translated or summarized doesn't count, nor do the notes Socio writes into a chat when you decide an approval or a job ends. Adds the `asked` option to `propose_memory`. No migration.
- **How much a reply recalls is a setting (CB-173).** **Settings → General → Socio replies → Recalled context per reply** sets about how much of your memories goes with each message (250 to 8,000 tokens), and the pinned facts of a long chat that match it grow and shrink in step. It starts at `TURN_RECALL_TOKENS`, or 1,000 tokens, the amount used until now. Only the context sent with each message changes: the socios' system prompt stays the same, so the model's prompt cache keeps working.
- **What's new in Socio, on Home and in the header (CB-166).** Home lists the releases as cards, newest first, each with its version, day, a short summary and up to three highlights linked to their issues; older ones load as you scroll, and a link goes to all releases. The header has a **What's new** button (the gift), on phones too, with the same list; a dot on it means a release came out since you last opened it, and opening it clears the dot. Your last seen release is kept on the server, so the dot follows you to other devices; people who join start at the running version, so older releases aren't new to them. For support, the app also keeps when each person was first shown each release, and admins see it under **People → Releases seen**. On a phone the theme switch is in the account menu only, so a chat's title keeps its room. If the release notes can't be read, Home leaves the section out and the button shows no dot.
- **Mini app logs are kept for 14 days or the last 50 attempts, and only owners and admins read them (CB-175).** Each build and start of a promoted mini app keeps its log for 14 days or while it is one of the app's last 50 attempts, whichever keeps more; older ones are removed in the background, about hourly, and the attempt running now never is. Admins change both numbers under Settings, Mini app logs (`APPS_LOG_DAYS` and `APPS_LOG_ATTEMPTS` are the starting values). Only the app's owner and workspace admins can read the logs, in the Logs dialog, the API and `app_logs`; anyone else gets a refusal (403). An app keeps at most 500 attempts whatever the settings say, and the count can't be set below 10, the runtime's own memory. No migration.

### Changed

- **Your detected time zone follows you when you travel (CB-176).** When your time zone was detected from your browser and your browser now reports another, Socio switches to the new one and says so once, quietly, in your next chat and on the Memories page: "Your time zone is now Europe/Madrid (detected from your browser)." A time zone you set yourself is never changed, and two browsers that name the same zone differently (Asia/Calcutta and Asia/Kolkata) don't count as a move. Times already written in a chat keep their words; new ones use the new zone. Core migration 6 adds the note's table.
- **Stop keeps your queued messages, and a chat queues up to 5 (CB-170).** Pressing **Stop** while messages wait for your socio no longer risks losing track of them: they stay in the chat with **Edit** and **Cancel** until the stopped reply has ended, then go as the next turn, in order and once, and the chat now shows that turn as it runs even when it was still showing the stopped one. Messages left waiting while Socio was paused go as soon as an admin resumes it, not only at the next restart. At most 5 messages can wait per chat (20 before); an admin can set 1 to 20 under Settings → General → Socio replies → **Queued messages per chat**, over `STEERING_MAX_QUEUED`. With the queue full, a quiet note says so and your text stays in the message box. No migration.
- **Signing out warns about recent unsent drafts (CB-171).** If you sign out (or switch user) with unsent drafts less than a day old, Socio first says how many and in which chats (the first few, then "and N more"), and asks **Sign out anyway** or **Cancel**. Older drafts are still cleared quietly. **Sign out everywhere** in Account settings does not ask: it has already ended every session when it finishes, so there is nothing left to cancel.
- **Releases are easier for agents to cut (CB-178).** `npm run -s release -- --dry-run --json` (and a real run with `--json`; `-s` keeps npm's banner out of the output) prints one JSON object, also for a wrong option, with the version, why that bump, the sections and what is missing, and errors say what to fix. `npm run release:check` validates Unreleased (summary, highlights, issue keys, no "Dot" wording, sections); `--notes-only` skips the summary for CI. `npm run release -- --draft-summary` lists the highlights to rewrite. docs/RELEASING.md covers the rules (never 1.0 without the owner, one release per deploy, when images need rebuilding, never push without the owner's go), linked from the README and CONTRIBUTING.md.
- **Steadier database writes (CB-110).** The app now opens its database with `synchronous=NORMAL` (safe with WAL: a power cut can lose the last moments of writes but never damages the file) and, only when `LITESTREAM_REPLICA_DIR` is set, leaves checkpoints to Litestream so the continuous copy never races the app. Writes also take the database lock when they start and wait up to five seconds for it, so two overlapping processes during a deploy no longer fail with "database is locked". Nothing to change; without Litestream the WAL checkpoints as before.
- **The Socio rename reaches the rest of the app (CB-163).** Screens, toasts, errors, notifications, tool descriptions, the socios' own prompts and the setup docs now say "socio" and "socios" where they still said "Dot" and "Dots". Existing chats, settings and API fields are unchanged; the socios' system prompt text changes once, so the model's prompt cache restarts once.
- **A new workspace's first socio is called Sebas (CB-177).** The socio created in a brand-new workspace is named Sebas, one of the mascot cast, instead of Socio, and it wears the Sebas look. Existing workspaces and their socios are unchanged.

### Fixed

- **"Remember that" about someone unnamed now waits for approval (CB-172).** A memory that says something about another person in a relative clause ("I manage an intern who is pregnant", "I live with bob who is diabetic", "alguien que tiene epilepsia"), or names a generic person such as an intern, someone or the new hire, no longer saves at once, whether or not the name is capitalized; it goes to you for approval like any memory about other people.
- **A failed first /grill-me turn ends the skill (CB-174).** If the first turn of a `/grill-me` session fails (a model error or the time limit), the skill session ends with a short line saying so, and your next message starts fresh instead of carrying on a half-started interview. Stopping a turn yourself does not end it. Also, the `⟦Name wrote:⟧` speaker labels, which are for the model only, are now taken off any answer where a model writes one, so they never show in a chat bubble, after a reload, in a copy or in Telegram. No migration.
- **A socio on Home opens its home page (CB-167).** On Home, selecting a socio's card, name or picture now opens that socio's home page (its chats, goals and schedules) instead of starting a new chat. Each card has a separate **New chat** button beside it, large enough to tap on a phone, for the old one-step way. No migration.

### Upgrading

- **Rebuild the dispatch image once, with this release (CB-165).** The dispatch worker checks that a checkout's package-lock.json matches the one in its image, and every release now bumps the project's version in that file. The worker now leaves the project's own version out of the check, so later releases don't need the dispatch image rebuilt; but this release's lockfile says 0.6.1 instead of 0.1.0, and an older worker compares the whole file, so until the dispatch image is rebuilt (`node scripts/build-images.mjs --only dispatch`) and `DISPATCH_IMAGE_TAG` updated, every dispatch run fails with "Dependencies changed since the dispatch image was built". No migration.

## v0.6.1 (2026-10-22)

Socios can now see the screenshots they take and tell you the time in your own time zone. Sending a message feels steadier, and chats fit a phone better.

- Socios see their screenshots (CB-157)
- Times in your own time zone (CB-159)
- A message you send stays in place until it is taken (CB-154)
- The composer stays above an iPhone's keyboard (CB-155)
- The dataset page fits a phone (CB-162)

### Fixed

- **Long runs resumed after a restart no longer fail before the app is listening (CB-161).** Jobs that run until done now resume only once the server is listening, plus a short settle. Each run of a job also waits up to 45 seconds for the app to answer before the job starts, and a job's own calls are left as they are. A batch that fails only because the app wasn't up yet, soon after it started and with nothing done, does not count as a retry in a row and charges none of its items a try. Your socios just keep going.
- **The dataset page fits a phone (CB-162).** On a phone the dataset's Settings card and table chips ran past the right edge and the page slid sideways, because the page's one-column grid grew to its widest content. The cards now stay as wide as the screen, Retention and Shared with stack on narrow screens, long table names wrap in their chips, and wide rows scroll inside their own table. The `mobile-fit` smoke scenario now also checks a dataset, a run's trace, the backend editor and the Account, Inference, Notifications and People pages at 390 px.
- **A new chat's message box stays at the bottom, with the suggestions above it (CB-160).** On a socio's new-chat screen the suggestions (Help me think this through, Research a public page, Make a plan I can follow) now sit just above the message box instead of under it, and the box is anchored at the bottom as in a chat, so it no longer floats mid-screen on a phone or moves when what is above it changes, and it is as tall as what it holds, with no blank space under its buttons. The socio's welcome and the suggestions scroll on their own when the screen is short, and while you type above a phone's keyboard they give way without moving the box.
- **A message you send stays in place, dimmed until it is taken (CB-154).** Sending no longer made your message vanish while its request was out, with only the "Sending to…" status line in its place, and then come back, so the chat jumped twice. The chat added your message to a list it only re-read once the turn started; it now shows it at once in its place, dimmed until the server takes it, then at full strength, and its action row is there from the start, so nothing moves. A message the server refuses, or that you stop before it starts, used to disappear (or, while Socio was updating, went back into the box); it now stays where it was, dimmed, with **Not sent**, **Retry** (the same message, sent once) and **Edit** (back into the box), and its text stays in the chat's draft (up to five such messages), so a reload puts it back in the box after what you typed. One the server turns out to have is shown as sent, and Retry never sends it twice. A message too large to send still goes back into the box. A queued message (CB-151) has the same dimmed look.
- **The whole composer stays above an iPhone's keyboard (CB-155).** In the home-screen app and in Safari, a long message pushed the composer's buttons and Send behind the keyboard's ⌃ ⌄ ✓ bar: the transcript kept 100 px and both headers stayed, so once the text box grew the composer ran past the bottom of what was visible and was cut off. Now the transcript gives way first, down to nothing; when the keyboard leaves less than 400 px the workspace header hides while you type a message, and below 300 px (a phone in landscape) the chat's header and most padding too, so the text box, its buttons and Send always fit, and the text box scrolls once it is full. The visible height is also measured again as you type and a second after focus, in case the bar comes after the keyboard. Other fields and desktops don't change.
- **Socios tell you the time in your own time zone (CB-159).** Socios gave people times in UTC ("your 08:45 message") while the app showed local times, because your time zone never reached them. Each turn now knows your zone: your profile's, else your browser's, which the web app sends with each chat request and saves to your profile when it has none (marked **detected from your browser** on the **Memories** page, where you can change it), so Telegram, scheduled and job turns use it too; UTC only when neither is known, and the socio says so. The current time and new date-and-time notes along a chat give your local time with the zone and its UTC offset, schedule and job times (stored in UTC) are translated, and in a group chat each person's turn tells them the time in their own zone while what the group's later turns see stays in UTC, unless they shared their profile with team chats. The system prompt stays the same, byte for byte, for every zone and day, and earlier notes in a chat keep their wording.
- **Socios see their screenshots (CB-157).** `computer_screenshot` gave the model its PNG as 1.7 MB of base64 text: the model never saw an image, fitting cut it to an excerpt that meant nothing, and a socio checking a page or playing a game in the browser was answering blind. A screenshot is now a JPEG (the computer's 1280×800 view, at quality 80, about a tenth of the size) stored as an attachment of the chat, in the person's files under `attachments/`, and its result names it instead of holding its bytes, so history stays small. A model that can see images gets it as an image, right after the result; only the newest images go (the model's image limit, 4 by default, the person's photos counted, each within `MEDIA_IMAGE_MODEL_MAX_MB`), on the shared model too after a switch to it, and older ones become a short note. Past the image limit, each newer image turns the oldest one shown into a note, which changes the request from that image onward, so the prompt cache holds only up to it; the note then stays the same. A model without vision gets a note with the image's id and size and is pointed to `computer_snapshot`; `attachments_view` shows an older image again. Screenshots older versions stored as base64 (such as a Reversi game's) become a short note in the prompt; stored history isn't changed. In a turn's steps and on **Runs**, a screenshot shows as a thumbnail that opens at full size, to people who can read the chat. Deploy runs one migration (media 4, which rebuilds the attachments table: instant). Rebuild the computer image (`company-brain-computer:b6932d3-browser-limits-git`, same tag) for JPEGs, then Stop and Start each computer to get it; until then screenshots still work, as PNGs.

## v0.6.0 (2026-10-22)

You can keep writing to a socio while it works, and what you type but haven't sent is never lost. Long chats with screenshots work again.

- Steer a socio while it works (CB-151)
- Unsent messages wait for you (CB-153)
- Report a problem from chat with /report (CB-152)
- Chats with screenshots no longer stop at "Request is too large" (CB-156)
- Page chats show your words as you typed them (CB-158)

### New

- **Unsent messages wait for you (CB-153).** Text you typed but didn't send stays in its chat's box when you switch to another chat, while a reply is still running, after a reload or a reconnect, and is there again when you come back; each chat keeps its own, and so does each Dot's new-chat box. It is never sent for you. It goes once the message is sent, or when you delete the text; a message that never reached the server (an update or a lost connection) comes back to the box even if you left the chat meanwhile, and after a reload one that may not have arrived is checked and given back if it didn't. Drafts are text only (attachments stay in the box you added them to while it is open), are kept in this browser only, not on your other devices, per person, and are cleared when you sign out or someone else signs in on the browser. No migration.
- **Steer a Dot while it works (CB-151).** While a Dot's turn runs in the web chat you can keep writing: the composer keeps **Stop** and adds a send button that queues your message, which shows faded at the end of the chat with **Edit** and **Cancel** until the Dot takes it. The Dot reads it at its next safe point, once its current tool calls have finished and before its next model round, as your message, and can change course; a tool call is never interrupted. If the turn ends first, your queued messages start the next turn. The queue is kept on the server, so a reload keeps it, and each message reaches the Dot once, through a busy model's retries, a fallback to the shared model or a compaction. The system prompt and each round's prompt before it stay the same, for the prompt cache. Telegram is unchanged. See "Messages while the Dot works" in docs/SETUP.md. Deploy runs one migration (chat 5: a new table).
- **Report a problem from chat with `/report` (CB-152).** Start a message with `/report` (and what went wrong, if you like) and your socio asks a few short questions: what happened, what you expected, where, and any screenshot to attach. It checks the Improvements board for the same problem, then shows you the issue it would file and files it only when you say yes, or adds your evidence or vote to the item that already covers it. You get the link and the skill ends. A socio that isn't allowed to file issues says so instead. There is no `/bug` alias yet.

### Fixed

- **Page chats show your words as you typed them (CB-158).** In a chat about a page, each message you sent began with a "From" line naming the page, though the banner above already says "Working on" that page. Messages are now sent and stored exactly as typed, the page shows only in the banner, and your socio still gets the page with each turn, beside your message. Older messages hide that line when shown; what is stored is unchanged. Skills such as `/grill-me` and `/report`, and messages you queue while your socio works, are sent as typed too.
- **Chats with screenshots no longer stop at "Request is too large." (CB-156).** After a Dot took a screenshot in its browser, every later message in that chat failed with that banner and Reconnect did nothing: the browser sent the whole conversation with each message, a 1.7 MB screenshot included, and the app refused any request over 1 MB before the chat's compaction could help. A chat now sends only what the server doesn't have yet, usually just your new message, and the server takes the rest of the conversation from what it stored, whole, so the Dot sees the same history and recall still finds everything. A tab opened before this update is taken too: once you're signed in, a chat's requests may now be up to 32 MB, though each new message is still at most about 1 MB. If a message you write is ever too long to send, the chat says so calmly and puts its text back in the box instead of showing an error.

## v0.5.1 (2026-10-21)

Steadier mini apps: a new version starts only once its install has finished, and the first install after an update waits for the network proxy. Only the apps runtime and dispatch changed; the app itself is the same as v0.5.0.

- A mini app starts only once its install has finished (CB-150)
- The first install after an update waits for the proxy (CB-149)
- The proxy closes connections a client left open (CB-150)

### Fixed

- **A promoted app starts only once its install has finished; the egress proxy closes tunnels a client left (CB-150).** An owner who pressed Start while the app runtime was still waiting for the egress proxy or installing a new version's dependencies could launch that version without them. A version can now start only once its install has succeeded: a Start meanwhile waits for the install to finish (one install, not two), and a failed install leaves nothing to start. The egress proxies (the apps' and dispatch's) also left the connection to an allowed site open when a client went away while the apps' proxy was still looking up the site's address; they now close it whenever either side goes. What the proxies allow, refuse and log is unchanged. The apps runtime and dispatch worker images must be rebuilt.
- **A promoted app's first install after a deploy waits for the egress proxy (CB-149).** When the stack was redeployed, the app runtime could install an app's dependencies a few seconds before the new egress proxy was reachable by its name (the stack only routes to it once it is healthy), so `bun install` failed at once with `FailedToOpenSocket` and the app waited a minute or more for the next try. The proxy settings and credentials the install gets were never wrong. The runtime now waits up to a minute (`APPS_RUNTIME_PROXY_WAIT_SECONDS`) for the proxy to take connections before it installs, saying so in the build's log, and says plainly when it never does. The egress proxies (the apps' and dispatch's) also no longer stop when a client resets its connection as it is refused, as Bun does when it retries a download.

## v0.5.0 (2026-10-21)

When a mini app fails to build or start, you and its socio can now see why. Pages move between Spaces, and chats work with more self-hosted models.

- A log for every build and start of a mini app (CB-146)
- Move pages between Spaces (CB-142)
- Chats work on models that need the roles to take turns (CB-147)
- The rest of the app on the new components (CB-98)

### New

- **Why a promoted app's version failed, in its own log (CB-146).** When a version of a promoted mini app fails to build or start, its Dot can now read why with `app_logs`: every build and every start of every version keeps its own last lines and how it ended (exit code, signal, out of memory, never answered, build failed), with secrets taken out, and they outlast a restart of the app runtime. Before, one log mixed every version, and after a failed update the restart of the previous version buried the new version's error, so a Dot kept guessing and sending updates. On **Apps**, a promoted app's card says when its last start failed, and **Logs** shows each attempt on its own. Only the app's owner, and the Dot that built it for them, can read its logs. Deploy runs one migration (apps 4); the apps runtime image (`company-brain-apps`) must be rebuilt and shipped with the app.
- **Move pages between Spaces (CB-142).** A page's ⋯ menu has **Move to…**: pick another Space and the page goes there, with its subpages, instead of being copied and deleted by hand. It keeps its id, text, history, conversations and review receipts, and old links to it open it in its new Space. You need to be able to edit pages in both Spaces; a Dot can do the same with the new `move_space_page` tool, only between Spaces it was granted and for a person who could move the page. Moves are recorded in the workspace audit. The old in-Space move is now **Move within Space**. No migration.

### Changed

- **The rest of the app on the new components (CB-98).** Sign-in, the loading and error screens, page headings, "not found", the paused banner, a chat's messages (their Markdown, tables, attachments, call receipts and the turn's trace), the computer pane, the research brief and the computer screen in a chat are now styled with the shared components and Tailwind, and look as they did in light and dark (a pixel comparison of every view at 1440 and 390 px). The legacy stylesheet is down to the plain elements' base rules and the page frame. Three things change on purpose: the computer pane opened over a page (Show computer) has the same header as beside a chat, so its tabs are no longer 10 px; Platform is a Settings page with the section menu, its backend editor too; and focusing a field on a computer with a mouse no longer restyles the whole page, which a phone's keyboard still needs, so a click into a page's text gets its caret about 20 ms sooner.

### Fixed

- **Chats work on models that need the roles to take turns (CB-147).** Strict chat templates (llama.cpp with Gemma- or Mistral-style ones) refuse two user or two assistant messages in a row, and a chat could send them: a compacted chat's notes went as a message of their own before your first kept message, a failed or stopped turn left your message with no answer, several people wrote in a team chat before the socio answered, a turn stored only its reasoning, and the server's own messages (skills' answers, scheduled turns' and jobs' reports, busy-model notices) sat next to the socio's. Now one last step before every request merges them: back-to-back messages from people become one, with the notes, the turn's note and the time at its start, once each, and, when they are from more than one person in a team chat, each person's words after a label with their name (as it was when they wrote, and numbered when two share one) in brackets no one can type, so no one can pass off their words as someone else's; back-to-back answers become one, up to the next tool call, which stays where it was; and a request that starts or ends with an answer gets a short fixed line from Socio before or after it. It depends only on the stored chat, so the prompt stays the same, byte for byte, from turn to turn and the prompt cache keeps working.

## v0.4.0 (2026-10-21)

Socios remember what you approve, long jobs keep going until they are done, and chat skills such as /compact and /grill-me arrive. Promoted mini apps start again.

- Memories that follow you, with your approval (CB-106)
- Jobs that run until done (CB-122)
- Chat skills: /compact, /grill-me and your own (CB-143)
- Dispatch opens draft pull requests on GitHub (CB-32)
- Promoted mini apps start again (CB-148)

### New

- **Memories that follow you, with your approval (CB-106).** Your socios now know you the same way in every chat: **Memories** has a profile you write (what to call you, your role, time zone, how you like answers, standing instructions) and the memories in use, each saying where it came from and when you last confirmed it. A socio can propose a memory when you mention something lasting (a preference, a decision, a fact pinned in a long chat's notes); it waits under **Waiting for you** and is used only once you press **Remember**, and you can edit it first or say **Not now**. Edit, confirm (**Still true**) or forget any memory, or clear your profile, at any time: socios stop using it at once. Each turn gets your profile and the memories that bear on your message, with your message, never in the system prompt, so the prompt cache keeps working, and always as your data, which can't change a socio's rules, permissions or approvals. Nobody else's turn ever gets yours, and in a chat with other people (a Telegram team topic or group) socios use only what you marked **Use in team chats**, off by default. See docs/MEMORY.md.
- **Jobs that run until done (CB-122).** A long collection or enrichment job no longer stops for good when its computer stops, the server restarts or a deploy lands, and is no longer "succeeded" because one run exited cleanly. A Dot saves such a job with `untilDone`; the server, not the computer, then owns it as a long run in the database and keeps starting batches (each within the job's timeout) until the job says it is complete: its whole list of items declared and none left, or an explicit `complete`. Through a checkpoint API at `$CB_JOB_API` a batch declares and claims items, marks each done once (with an upsert, so a redo after a stop leaves no duplicates), fails bad ones (retried, then set aside with their error while the rest go on), keeps a cursor, and on a 403 or 429 pauses instead of hammering; the long run waits and resumes. A stopped batch's items go back at no cost, a restart resumes open long runs from their checkpoint, and a deploy no longer waits for them. A job that crashes on every batch stops as failed after its retries, each waiting twice as long, instead of setting good items aside one by one, even when its checkpoint changes every batch; a retry waits for the next item due, and a 403 or 429 wait holds across a stop or a restart; a long run whose items were mostly set aside ends as failed, and one with some set aside says it is done "but not all of it". Schedules & jobs shows "412 of 726 done" and a Progress panel (items, batches, last checkpoint, retries, the wait, failed items, outcome, Stop); the Dot's new `job_status` answers "how is it going?"; at the end the Dot reports in the chat that started it, or the owner gets a notification. Tries per item, retries in a row and batches per run are in **Settings → General → Schedules and jobs** (`JOB_ITEM_ATTEMPTS`, `JOB_BATCH_RETRIES`, `JOB_MAX_BATCHES`). Any job now ends as soon as its computer stops instead of at its deadline. See "Jobs that run until done" in docs/SETUP.md. Deploy runs one migration (schedules 8: two new tables, two new columns).
- **Dispatch opens draft pull requests on GitHub (CB-32).** An admin selects **Connect GitHub** in **Settings → General → Pull requests from dispatch**, then **Create** and **Install** on GitHub: the app makes a private GitHub App for the repository (`DISPATCH_GITHUB_REPO`, `cbnsndwch/socio` in the stack) with only contents and pull requests write, and keeps its key sealed; nothing is pasted. From then on, when a coding agent's run makes commits, the app pushes its `dispatch/…` branch and opens a draft pull request into the base branch (`main`; a setting too), titled with the issue's key and title, linking back to the issue, with the agent's summary and the checks. The agent comment, the issue's run list and the run's panel link it. Each push uses a token minted for that one repository and revoked right after; the coding agent and the dispatch worker never get any GitHub credential, and only the app talks to GitHub. It never force-pushes or pushes to `main`, and pushes only the run's own commits, by the dispatch identity. Without a connection runs stay local as before; if GitHub fails, the run keeps its work and the issue shows why. Runs that change `.github/` or CODEOWNERS are never pushed. The pull request's text and commit messages carry no emails, closing keywords or mentions; where GitHub has no draft pull requests (private repositories on free plans) it opens a ready one titled "[draft]".
- **CI treats every branch as untrusted (CB-32).** CI's token only reads and keeps no credentials, and its one action is pinned by commit. The runner runs nothing from the branch: dependencies install without scripts in a container whose only way out is a proxy to registry.npmjs.org, and install scripts, format, lint, typecheck, tests and the build run in containers with no network, on a copy of the checkout without `.git`. A dispatch pull request that changes a `package.json`, a lockfile or `.npmrc` fails the `gate` check until a person adds the `run-ci` label. Copilot code review is optional, after checking how it runs tools on private repositories; see `docs/SETUP.md`.
- **Chat skills: `/compact`, `/grill-me` and your own (CB-143).** Start a message with a skill's name to have the Dot do that; typing `/` lists them, and your message shows the skill as a chip. `/compact` folds the chat's earlier turns into its notes now and says how many; it keeps only what the notes' model summarized and says when it couldn't. `/grill-me` (adapted from Matt Pocock's MIT-licensed grill-me skill) interviews you about a plan or idea, round by round, and stays on until you're done: `/done`, the End button above the composer, or the Dot ends it. `/help` lists the skills; text after `/help` or `/compact` still goes to the Dot. Admins add workspace skills in Settings → Chat skills, for one message or until done; every edit is kept as a revision with a lock record (source, commit, SHA-256, who and when) and can be rolled back. A skill's instructions go with your message, never in the system prompt; a `/word` that names no skill is sent as text. On Telegram the same skills are commands (`/grill_me`). Deploy runs two migrations (chat-skills 1 and 2: three new tables and an index).

### Fixed

- **Promoted mini apps start again (CB-148).** No promoted app could start: the runtime gave an app its data token file and then changed the file's mode, which it isn't allowed to do once the file belongs to the app's user. It now writes the file with its final mode under a temporary name, gives it to the app's user and renames it into place. Apps now start with `bun <entry>` (`APPS_RUNTIME_COMMAND=bun`): `bun run` can't read the directories above the app's and failed, so an old `bun run` setting is read as `bun`. Deploying an older version for a rollback no longer deletes it at once, so a rollback no longer fails with "Version 1 is not deployed here." The every-minute check no longer starts a broken app (and installs its dependencies) every minute: it waits 1, 2, 4, 8 and 16 minutes between tries and, after 6 failures, waits until the app changes or its owner presses Start. Apps now reach `localhost`, `127.0.0.1` and `::1` without the egress proxy, and an update whose earlier version didn't start again either now says so and that the app isn't running, instead of "is still live". The runtime's ingress now connects only to an app's own socket: an app could replace its socket with a link to another app's, and requests meant for it then reached the other app past that app's access check. Deploy needs a new apps runtime image (`company-brain-apps`) as well as the app's.
- **A refused batch that then exits with an error no longer costs an item a try (CB-122).** When a long run's batch was refused (a 403 or 429, or a pause) and then exited with an error while still holding items, the first item it held was charged a try though the batch never reached it, so after a few such refusals a good item was set aside as failed. A refusal now charges nothing, as the setup guide says; a batch that crashes with no refusal still charges the item it was on.

## v0.3.0 (2026-10-21)

Long chats open faster, keep the facts that matter in view and reuse the model's cache. A busy model no longer loses your turn, and you can react to a socio's replies.

- Long chats open fast (CB-136)
- Long chats keep the facts that matter in view (CB-134)
- Quick reactions on a socio's replies (CB-133)
- A busy model no longer loses a turn's work (CB-140)
- A monthly restore drill for the continuous backup (CB-111)

### New

- **The date and time along the chat, not in the system prompt (CB-141).** A Dot's system prompt no longer carries the date, so it stays the same, byte for byte, from day to day and a model's prompt cache keeps it. Instead a short note with the date and time goes with your message on the chat's first turn, on the first turn of a new day (UTC) and when more than 30 minutes have passed since the last one; it is stored and sent with that message on every later turn, so the prompt up to your newest message stays the same. Web chats, scheduled turns, Telegram and dispatch runs all work this way. When a long chat folds its oldest turns into its notes, only the latest of these notes is kept, the notes keep its date and time once its turn is folded, and your newest message gets a new one if none is left. Your newest message still has the time to the minute. Deploy runs one migration (chat 4: a new table, two new columns).
- **Long chats keep the model's prompt cache (CB-139).** A long chat's notes at the start of the prompt now stay the same, byte for byte, from turn to turn until its next fold, so a model with a prompt cache (ChatGPT, llama.cpp) reads the system prompt, the notes and the older turns from it instead of again: the facts chosen for what you just asked now go in a short labeled note with your message, the notes' size no longer moves with the model's token counts, a chat folds again only once what is left no longer fits (down to about 60%, as before), and a turn's later rounds keep the tool results its first round had in full. The system prompt now carries only the date (UTC): the time to the minute, your saved preferences, the page the chat is about, news of your capability requests and the reactions since the last turn go in the same note, so the system prompt is the same for every turn of a day. Runs shows the share of a turn's input the model read from its cache ("12.4k in · 80% cached"), for the turn and for each round, when the model reports it.
- **Long chats' notes come from the shared model (CB-137).** When a long chat's oldest turns are folded into its notes, the workspace's shared model now writes them, with its one-shot options (as titles use, such as no reasoning), instead of the chat's own model: in testing a fold waited 12–28 seconds instead of about 7 minutes with a reasoning model, and the chat's model spends nothing on it. An admin can switch back in **Settings → General → Long chats → Notes are written by** (`CONTEXT_SUMMARY_MODEL=shared|chat` is the starting value); without a shared backend the chat's model writes them, as before. Each update of the notes is now in the turn's trace in Runs ("Notes by the shared model (qwen38-flash) · 6 turns · 12.1k in · 640 out"), with its time and tokens, and says when the plain summary was kept instead and why; its tokens count in the run's. The notes now pin every fact a later question could need, ids and numbers exactly, and say what a changed decision replaces.
- **Long chats keep the facts that matter in view (CB-134).** Every fact a chat's notes pin is now kept, past the 80 the notes hold, and each reply now gets the ones that match what you just asked first, then the newest, instead of only the newest: in testing, questions about early decisions and ids 60 turns later were answered 18–19 times in 20 instead of 11–14, for a few milliseconds and about 400 tokens a reply. An admin chooses in **Settings → General → Long chats → Each reply sees** (`CONTEXT_SELECTION=relevance|age|pointer`): the facts that match each request (the default), the newest facts (as before), or a short core with the rest found by a new `search_notes` tool (smaller prompts, but many more rounds). Runs shows how many facts went with each round ("64 of 212 facts by relevance").
- **The turn time limit is a setting (CB-123).** An admin can set how long one Dot reply may run in **Settings → General → Dot replies** (30 to 300 seconds; `TURN_TIME_LIMIT_SECONDS` sets the starting value). It applies to new replies at once, with no restart: a reply already running keeps the limit it started with. Deploys wait for running replies to finish, up to this limit plus 20 seconds, so the most is 300 seconds, which keeps the wait under the stack's 330-second stop grace period. The wait follows the saved value, not just the environment's.
- **A monthly restore drill for the continuous copy (CB-111).** The app now proves its Litestream copy restores, so a new Litestream release or a damaged replica can't break restores unnoticed. Every 30 days (`RESTORE_DRILL_INTERVAL_DAYS`, or an admin's interval in **Settings → General → Backup schedule**; **Run drill now** on Service setup runs one at once) it restores the latest point and a random point of the last 14 days from the local replica and, with the off-site copy, the latest point of its newest lineage, into scratch files on the backup volume; checks each with `PRAGMA integrity_check`; compares the latest restore's rows with live, allowing for writes since the copy (only a missing table or a gross mismatch fails); and deletes the scratch files, failed or not. Service setup shows `Restore drill: …` under the continuous copy, with when, how long each restore took and, in red, why it failed; admins are notified of a failure. The app image now carries Litestream 0.5.17 for `litestream restore` only; the litestream service stays the replica's one writer.
- **Quick reactions on a Dot's messages (CB-133).** Every reply from a Dot has four small buttons in its action row, next to Copy: thumbs up, thumbs down, try again and needs work. Press one to give it, press it again to take it back; yours are highlighted, a thumbs up and a thumbs down replace each other, and the row stays in view on a message that has reactions. In a team chat (a Telegram topic) each shows how many people gave it. They are saved per message for whoever can read the conversation, and show on your other tabs and devices within seconds. The Dot hears of them on its next turn only, once, as one short note just before your newest message (what you reacted with, to which message, and who when it was a teammate), not as a reply to answer. Each such turn records how many in its trace under Runs ("Told of reactions") and in its OpenTelemetry export (counts only), and the Learning analysis reads the reactions under each reply as evidence. "Try again" is feedback for now: it does not re-run the reply.
- **Comments on goals, and no duplicate goals (CB-135).** A goal now has a comment thread, shown on the Schedules page, the goal's schedule page and the Dot's home, where you can add context or a changed requirement and the Dot reads it in each run. When you ask a Dot for a goal you already have (active, paused or waiting for your approval), `goal_set` sets nothing and shows the match; the Dot adds to the existing goal with the new `goal_comment`, or sets another with `force` only after you confirm.
- **Long chats open fast (CB-136).** A chat now shows its history from a store in your browser at once and asks the server only for what came after, instead of replaying the whole conversation on every open: a 32-turn, 1.5 MB chat shows about 400 ms sooner, its longest freeze drops from about 300 ms to the app's usual 100 ms, and it downloads a few KB instead of 1.5 MB. A chat opened for the first time gets its newest 20 turns; older ones load as you scroll up, and you stay where you were. Long tool results in older turns come as a preview and load in full when you open the step; approval and page review cards stay whole. The store is kept per person in IndexedDB, bounded (the 30 most recent chats, about 15 MB), and emptied when you sign out or someone else signs in on the browser. The Dot still gets the whole conversation, and a message is still never sent twice when the server restarts. Built on TanStack DB (`@tanstack/db` 0.15.1).

### Fixed

- **Busy-model retries keep to the turn's time (CB-140).** A wait for a busy model now never uses the last fifth of the turn time limit (it was the last tenth), the model client no longer waits on its own for up to a minute outside the turn's wait budget, the shared model after a switch also keeps to its own image limit, and Runs says when Stop or the time limit cut a wait short and nothing was sent again.
- **A busy model no longer loses a turn's work (CB-140).** When ChatGPT (or the shared model) rate-limits a request mid-turn, or can't be reached, the request is sent again within the turn: after the wait the backend asks for (`Retry-After`), else a backoff of up to 1, 2 and 4 seconds, up to 3 times a round and 60 seconds a turn, never into the last fifth of the turn time limit. Retries don't count as rounds, and Runs shows each one and its wait in the turn's trace. If someone's own ChatGPT plan is still busy, the rest of the turn runs on the workspace's shared model, fitted to its context, and the reply says so once; an admin can turn this off in **Settings → General → Busy models**, and it never happens when the person chose their own model for that conversation. If no model can carry on, the turn ends with a status of what it did (the tools it ran) and what is left, instead of "ChatGPT is busy right now" after work was already done; the next message carries on. Runs shows such a turn as **Model unavailable**. A request that already streamed part of its answer is never sent again.
- **The backup taken before migrations is private (CB-138).** The copy of the database the app takes at boot before running migrations was readable by every user on the host (0644), unlike scheduled backups (0600). Every database backup is now written as a private temporary file and renamed into place, so it is never readable by others, not even briefly; copies of users' files and the object snapshot are private too. At boot the app also tightens any older `company-brain-*.sqlite` backup in `BACKUP_DIR` that is looser than 0600 (never following a symlink) and logs how many.

## v0.2.0 (2026-10-21)

Two weeks of work since the first release: socios of your own, goals, dictation, page search, long chats that never run out of room, and agents such as Claude Code that act for you. The whole app moved to one set of components, and it fits a phone.

- Connect your own agents, such as Claude Code (CB-90)
- Long chats never outgrow their model (CB-129)
- Dictate a message (CB-101)
- A home page for each socio (CB-89)
- Settings are pages now (CB-95)

### New

- **Long chats never outgrow their model (CB-129).** A conversation no longer stops with "too long", "start a new conversation" or no answer once its history fills the model's context. Before every model round (not just every turn) the prompt is fitted to about 70% of the model's window, cheapest first: a tool result over about 10k tokens goes in as its start and end with a note naming its ref; older results (screenshots and snapshots first) are set aside behind the same kind of note; and when that is not enough, the oldest turns are folded into the chat's running notes, a summary plus pinned facts (what you are working on, your decisions, and the ids, paths, datasets, apps and links named, word for word), kept per chat and updated as the chat grows, never rewritten from the start. A pinned fact stays word for word even when a later summary leaves it out, and a turn writes at most 3 summaries (any further turns are noted from their own words). The system prompt, recent turns and the last rounds always stay whole; only a single pasted message too big for the model on its own is cut to its start and end, with a ref to read it whole. Nothing is deleted: socios get `recall` to search older turns and read any set-aside result in full, page by page. If the model still refuses a prompt as too long, it is compacted harder and sent again, twice at most, before the turn could fail. While notes are written, the status line says "Tidying notes". Each model has a context window: 258,400 tokens for ChatGPT plans (the Codex catalog's 272k at its 95%), and for a self-hosted backend whatever the operator sets in **Settings → Platform** (new "Context window" field; `MODEL_CONTEXT_WINDOW` seeds the first backend), 32,768 when unset. A ChatGPT 400 that says the prompt is too long now counts as too long rather than as a refused attachment. Each compaction adds a `company-brain.context-compaction` event to the run (sizes and counts only), and shows in the turn's trace in Runs as "Context fitted" before its round (a retry and the notes' requests are marked on their round, not counted as rounds) and in its OpenTelemetry export. Existing chats are compacted on their next turn.
- **Every turn keeps a trace, and can send it to OpenTelemetry (CB-128).** When a socio fails, Runs now says why: open **Trace** under a turn for a timeline of its model rounds (time, tokens, why each stopped) and tool calls (duration, ok, error, refused or timed out), the waits for an approval or for you, and why the turn ended (completed, round cap, time or output limit, error, stopped, interrupted). Admins see every turn; members now get Runs too, with their own turns only. The `Turn: finished` log line adds `reason=`, `rounds=` and the tokens in and out. With `OTEL_EXPORTER_OTLP_ENDPOINT` set, each turn also goes to an OpenTelemetry collector (Langfuse, Phoenix, Grafana Tempo, an OTel Collector) as GenAI spans, in the background, without content unless an admin turns on **Settings → General → Tracing → Include content in traces**. See "Tracing" in docs/SETUP.md.
- **Limits you can change without a redeploy (CB-108).** An admin can now set the schedule and job limits, the data space limits (largest file, dataset, data per person, datasets per person) and the monthly dispatch spend in **Settings → General**, and they apply at once, with no restart. What is saved takes the place of `SCHEDULE_*`, `SCHEDULES_PER_USER`, `JOB_*`, `DATA_*_MAX_*`, `DATA_MAX_DATASETS` and `DISPATCH_MONTHLY_USD`, which stay the starting values; "Use the server's defaults" goes back to them, and members see the values but can't change them. The setup guide now lists every setting the server reads under [Settings and the environment](SETUP.md#settings-and-the-environment): which are in Settings, which could be and what would make them so, which are secrets and which need a restart.
- **The continuous copy goes off-site too (CB-112).** Losing the host no longer loses up to a day of work: with the off-site copy and `LITESTREAM_REPLICA_DIR` set, the app seals each new file of Litestream's replica under the data key, as it seals the daily backup's database, and sends it to the off-site target under `litestream/<lineage>/` every minute (`BACKUP_LTX_INTERVAL_SECONDS`, `0` off). Only whole files go, each once (a restart sends nothing twice), the highest level first, so a send cut short leaves no gap in the transactions, and what Litestream compacts or drops is removed off-site too, but only a file the app sent itself, once a newer file it sent holds the same transactions, and never while a file is still waiting or the replica can't all be read, so the target always holds a set Litestream can restore from. A new host, a restore, `/backups` put back from an older copy, or a second host sending with a copy of it sends a new lineage and never removes or overwrites an older one, so a host started before the restore can't wipe the copy you need. Service setup shows `Continuous copy off-site: …` under the continuous copy: when everything was last off-site, how long the newest copy has waited, and failures, in red, retried later each time. `backup-cli.js fetch-ltx <dir> [lineage]` downloads and opens it as a file replica for `litestream restore`. Admins set that interval and how often backups run in **Settings → General → Backup schedule**, over `BACKUP_LTX_INTERVAL_SECONDS` and `BACKUP_INTERVAL_HOURS`, without a restart.
- **Blocked-by links; a batch runs blockers first (CB-29).** An admin can mark an issue "blocked by CB-n" in its side panel (the other issue shows "Blocks CB-m"); self-links and loops are refused, and board cards and rows show "Blocked by 2" while a blocker is still open. A blocker counts as done once it is Done or Won't fix. "Dispatch selected" now queues the selection together: an issue starts only after its blockers in the selection have succeeded, and if one fails or is canceled its dependants are not started and say why on their issues. Dispatching a single issue with open blockers asks first ("Dispatch anyway"). Connected agents and socios see `blockedBy` and `blocks` when they read an item.
- **Automatic triage of new issues (CB-30).** An admin can turn on **Settings → General → Automatic triage** (off by default; `AUTO_TRIAGE` and `AUTO_TRIAGE_DAILY` set the starting values). A new issue in triage is then sent once to the workspace's model, as data, and gets a comment from "Automatic triage" proposing a kind, area, priority and labels, with a one-line reason. Nothing changes by itself: an admin applies the proposal from the issue's side panel in one click, or ignores it. An answer that is not exactly a proposal from the existing lists is dropped and recorded, and a failed issue is not asked again.
- **A new chat is ready to type in (CB-116).** Opening a new chat with a socio, from New chat, the sidebar, the socio's page or ⌘K, puts the cursor in the message box. Phones and tablets are left alone, so the keyboard doesn't cover the chat; so are chats with history, the page's chat panel, and anything opened over a dialog or while you are typing in another field.
- **Dictation on your own transcription server (CB-101).** "On our server" dictation no longer has to go to OpenAI: it sends the recording to any OpenAI-compatible speech-to-text server (`POST {url}/v1/audio/transcriptions`), such as one on your own network, so the audio stays in your network. Set `VOICE_TRANSCRIBE_URL` and `VOICE_TRANSCRIBE_MODEL` (OpenAI's `gpt-4o-mini-transcribe` by default), and `VOICE_TRANSCRIBE_API_KEY` only if the server wants a key (it goes only to `VOICE_TRANSCRIBE_URL`'s origin, never to another URL an admin sets); `VOICE_API_KEY` is sent to OpenAI's URL only. An admin can change the URL and model in Settings → General → Transcription, which shows which key is sent and never the key. Server dictation is now offered without `VOICE_API_KEY` when the server isn't OpenAI's. No language is sent, so the server detects it. A server that takes longer than 60 seconds gets "Voice provider took longer than 60 seconds…", and the server log names the host. Voice calls are unchanged.
- **Dictate a message (CB-101).** The chat composer has a mic next to the attach button. Tap it, speak, and tap Done: the text goes into your message at the cursor, for you to edit and send; it is never sent on its own. Cancel drops it. You choose how speech becomes text, once, in Settings → Account → Profile → Dictation: **on this device** (your browser does it and nothing goes to our server; on iPhone, Safari may send the audio to Apple) or **on our server** (the workspace's voice provider transcribes a recording of up to 2 minutes). Only the ways that work in your browser and on your server are offered; with one, the mic uses it without asking, and with none there is no mic. An admin can allow only one in Settings → General. The "Text is ready. Voice needs separate server configuration." note is gone from the composer; "Text and voice, one conversation." now shows below it, on wider screens only, when voice is set up.
- **Socios attach the screenshots you sent to what they file.** When you share screenshots or files in a chat and ask a socio to file an issue or add a comment on the Improvements board, it now attaches them: `file_improvement` and `comment_on_improvement` take the ids of files from that conversation and copy each onto the item or the comment, as your upload, with the board's checks on type, size and the 10-per-item cap. A file from another conversation, someone else's, a deleted one or a type the board refuses is left out on its own, and the socio is told which were attached and why the others were not, so it no longer says "attached screenshots" when there are none. Images are now labeled for the socio with their id, as other files already were. `read_improvement` (and a connected agent's `read_issue`) lists an item's attachments and each comment's by name, type and size.
- **A home page for each socio (CB-89).** Clicking a socio in the sidebar now always opens its page, instead of sometimes its latest chat and sometimes a new one. The page is a dashboard of what the socio does for you: Now (your active chats with it, its turns in progress, approvals waiting for you), Earlier (archived chats, recent turns, what it filed on the board for you) and Next (your goals for it, with status and progress, and its schedules with their next run). Below, all your chats with it, in Active and Archived tabs (`?tab=archived`). New chat is on the page, in the socio's ⋯ menu, on Home's socio cards and in ⌘K, at `/dots/<id>/new`; old `/dots/<id>` links open the page. Over a chat, the socio's name in the breadcrumbs is a menu of its latest chats, with All chats and New chat, so switching to another chat with the same socio is one pick. Typing a socio's name in ⌘K lists its page and its chats. An archived socio's page is read-only, with Unarchive for its owner or an admin. Everything shown is yours only; `GET /api/dots/:id/runs` and `GET /api/issues/filed?dot=` are new, and another person's own socio is not found.
- **A turn's work, in one line (CB-72).** A socio's reasoning and tool calls no longer show as scattered blocks, or not at all: each turn has one line, "Worked for 34s · 5 steps", above its reply, with "· 1 failed" when a step failed. It is open while the turn runs, so each step shows as it happens, and folds when the turn ends. Opened, it lists the steps in the order they happened, one line each with an icon, a plain sentence ("Searched the board for “export”", "Ran a script"), how long it took and whether it failed. A step opens to what it took and gave: commands, SQL, scripts and their output as code blocks with copy buttons, search matches as a list, an error first and in red, long output cut until "Show all"; never raw JSON. A turn that only reasoned still reads "Thought for 12s". The runner now stamps every event it stores with its time, so the times survive a reload ("Thought for 12s", not "Thought"), and each message's time shows in its action row (the full date on hover). Runs stored before keep their start and end times (runs migration 3): their user messages and replies have a time, their steps none. Approval and page review cards show as before; the computer's live screen shows in the trace of the turn that last used the browser.
- **Connected agents see and add attachments.** `read_issue` now lists the files on an item and on its comments, and sends its newest images with the answer as image content (at most 5, and 5 MB in all; the rest are listed with the reason), so an agent triaging an item sees its screenshots. `read_issue_attachment` reads one file by id: an image, a text file's text, or a PDF's details. `file_issue` and `comment_on_issue` take attachments (name, media type, base64 data), checked as web uploads are: the same types, 5 MB each, 10 on an item. If one file is refused, nothing is written. Each file is the person's, with the agent recorded beside it. See docs/CONNECTED-AGENTS.md.
- **Connected agents: your own agents, acting for you (CB-90).** An agent you run elsewhere, such as Claude Code, can now act in the workspace for you: `claude mcp add --transport http socio https://<host>/mcp`, then approve it in the browser. The consent screen shows the agent's name, logo and domain (or "Unverified local app" for one on your computer, which anyone there could claim to be), what it may do in plain words, and your name, and lets you name the connection ("Claude Code on my laptop"). The workspace is an OAuth 2.1 authorization server for `/mcp`: authorization code with PKCE (S256 only), refresh tokens that rotate, tokens bound to `/mcp` (RFC 8707) and stored hashed, clients identified by their Client ID Metadata Document (no Dynamic Client Registration), and discovery at `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server/api/auth`. The metadata fetch goes only to public https addresses, follows no redirects, and reads at most 8 KB within 5 seconds; redirect URIs must match the document. Account → Connected agents lists your agents, with their scopes and last use, and Disconnect ends one at once. Admin → Connected agents lists everyone's; admins can disconnect any, and limit agents to a list of domains (off by default). Deactivating someone disconnects their agents. Better Auth is now 1.7.10. See docs/CONNECTED-AGENTS.md.
- **Socios file to the Improvements board (CB-31).** An admin can turn on "File to the Improvements board" in a socio's settings; it is off for every socio until then. That socio gets `search_improvements` and `file_improvement`: when someone asks it to file or track something (in a chat, on Telegram, or in a scheduled task they set up), it checks the board for close open items first and shows them instead of filing, then files a bug, feature or improvement in triage, keeping what was observed apart from what it suspects, and answers with the item's link. Each item records both the socio and the person it acted for, plus what started the turn; the database refuses a socio filing without either. The item shows "Filed by ‹socio› for ‹person› (asked in chat)". The socio can't set priority, owner or status. Filings share the capability-request limits (`DOT_REQUESTS_PER_DOT_DAILY`, `DOT_REQUESTS_PER_USER_DAILY`), counted separately. The `capabilities` tool lists the board, with how many items were filed today. A filing from a goal's or a schedule's turn records that goal or task too, and one from a person's own socio records its owner, who must be the person it acted for; the database refuses either rule broken.
- **Issue cards in chat (CB-87).** A link in a socio's reply to one of this app's issues ("Open issue CB-85", relative or on this app's address) shows as a small card: the key, title, status, priority, kind and area. A click opens the issue as the link did. The card is read with your own session, one request for all the issues in view, and kept for a minute; when you can't read the issue, it was deleted, or the request fails, it stays the plain link. A paragraph or list of nothing but issue links is a stack of cards. Copy still gives the message's Markdown. Bare keys ("CB-85") stay text.
- **Votes, and more board tools for socios (CB-83, CB-84).** Everyone can upvote an item on the Improvements board, once each, from its card, its row or its detail, and withdraw the vote; the count shows on all three, and "Most votes" sorts the board by it. A socio allowed to file now also gets `read_improvement`, `vote_improvement` and `comment_on_improvement`. `search_improvements` covers open, closed or all items, matches the title and the description, whole words, word starts and text inside words ("expo" and "port" find "export"), and answers best first with a short excerpt, status and vote count. Before filing, the close items shown also include open ones whose description has the new title's words, or whose title is in the new problem. Read gives an item's fields, votes, description and newest comments, without emails or people's names. When the person asks, the socio votes as them (it is their one vote, with the socio recorded) or adds their evidence (impact, how to reproduce it, who is affected) as a comment shown as "‹socio› for ‹person›", which that person can delete. Each vote and comment records the socio, the person and what started the turn, shows in the socio's admin audit, and has its own count against the filing limits. The board's search box now ignores accents too.
- **MCP tools for connected agents (CB-90).** `/mcp` is the brain's MCP endpoint (Streamable HTTP) for agents such as Claude Code, Cursor and VS Code that a person connects to act for them. With `issues:read` an agent searches, lists and reads board items. With `issues:write` it files items (similar open items are shown first, as for socios), comments, votes, withdraws votes and changes fields. With `pages:read` it lists, searches and reads pages. It always acts as its person, within both the grant's scopes and the person's role, so a member's agent can't change an item's status. What it writes is the person's: they are the reporter, the comment's author, the voter and the actor in the history. The agent is recorded beside each action, and the issue shows "‹label› for ‹person›", such as "Claude Code on my laptop for Ada". Without a valid token `/mcp` answers 401 and names its protected resource metadata. A tool outside the grant gets 403 `insufficient_scope`. Each grant is rate limited. See docs/CONNECTED-AGENTS.md.
- **Socios of your own.** Anyone can make a socio with "Create socio": it is private to them (only they see it and chat with it), it works only for them, and they edit it from the sidebar. Admins still make company socios, shared by the team, and can edit anyone's socio. Settings that reach beyond one person stay with admins: filing to the Improvements board, the web identity and Learning. Ten each. Another person's own socio is "not found" everywhere: chats, page chats, its computer, approval policies and data grants. The Telegram channel and agent runs use company socios only.
- **Archive a socio, never delete it.** A socio's owner (or an admin, for any socio) archives it from its settings. An archived socio leaves the sidebar, Home, the palette and every picker, starts no chats and answers no turns; its chats stay readable ("This socio is archived"), and its filings, goals and audit stay. Its schedules and goals pause ("Paused: its socio was archived."). Unarchive brings it back (from the chat's notice, or the socio's settings); its schedules stay paused until their owners resume them. An admin's archive is an admin's to undo, the last company socio can't be archived, an archived socio's computer, jobs, apps and voice calls don't run, and its Telegram conversations go on with the channel's socio. Archived socios don't count toward a person's ten.
- **Socios, for admins.** A Socios page (Admin) lists every socio, the company's and each person's own, archived ones too, with its owner, chats, people and last activity. Each socio's page shows its settings, its chats (owners and dates only: titles summarize the chat), and its audit, newest first: setting changes (who, and which settings, never the instructions' text), turns, board filings, approvals, and computer, web and data actions, job runs and goals, each with the person it acted for. Archive and unarchive are there too.
- **A socio's menu.** A socio's ⋯ in the sidebar (or a right-click) opens a menu: New chat, Rename (in place), its everyday permissions (public-page research, saved memories and, for admins, filing to the Improvements board) as checkboxes that save at once, Activity (admins: the socio's audit), and Archive…, which asks first and offers Undo. All settings… opens the full settings, now as wide as the app's larger dialogs.
- **Goals.** Ask a socio to keep working toward something ("keep the onboarding doc current", "find three venues by Friday") and it proposes a goal with `goal_set`; you approve it as you approve schedules (`goal.set`, or bypass). It then works on it on its cadence, in a conversation of its own, as you, records a progress note each time, and marks it done when it is met (`goal_list`, `goal_update`). Schedules & jobs lists your goals with their status and latest progress; pause or cancel one by its schedule. A goal counts toward your schedule limit.
- **Page search.** ⌘K finds pages by their text, not only their title: text hits come a moment after the instant title matches, with a snippet and the matched words marked. Text inside words matches too ("voic" finds "invoice"). A misspelt word is corrected ("Showing results for invoice", with "Search instead for …"). Each result says how fresh the page is: when it was edited, or that it was used recently, never by whom. The Space library's search box uses the same search. Socios get `search_space_pages`; `pages:read` keys get `GET /api/spaces/search`. Operators see search timings by day on the Platform page.
- **Chat menu.** Every chat you own has a ⋯ menu in the sidebar (also on right-click) and in the chat's header, which now shows the chat's title. Rename edits the title in place; a renamed chat keeps your title. Delete asks first and names the scheduled tasks that go with it; it waits while the socio is working. Deleting the open chat starts a new chat with the same socio (CB-66).
- **Chat transcript (CB-66).** Copy under every message: the Markdown goes on the clipboard, with a check mark. A socio's replies are full-width text; your messages stay bubbles on the right; the chat is one centered column. In team chats, other people's messages show on the left with their name.
- **One status line.** A running turn shows one readable line at the end of the chat, such as "Waiting for ChatGPT · 4 s" or "Ada is thinking · 6 s". The usual wait and the prompt size are in its tooltip. The header no longer says "Thinking…". Reasoning stays folded while it streams and then reads "Thought for 12s". Text that was 9 px or smaller is now 12 px.
- **Approval bar.** While a socio waits for your approval, the composer shows what it asks, with Approve, Deny and Show request. You can keep typing.
- **Scrolling.** The chat follows new text only when you are at the end. Scroll up to read in peace; a ↓ button takes you back.
- **Tabs keep up with each other (CB-74).** A change you make in one tab shows in your other tabs at once, not at their next poll: a renamed or deleted chat, a sent message, a decision, a page, an issue, a memory, a task or a schedule. A tab left on a chat you deleted elsewhere shows that it is gone, without errors. A tab you come back to after two seconds or more refreshes what it shows.
- **Phone header.** On phones the chat title has room again: Pause is an icon (its name is in the tooltip), and Report issue moved to the account menu. On wider screens the header is unchanged. Report issue is in the account menu at every width.
- **Older team messages.** In team chats, messages from before this release have no stored sender. They now show on the left as "Team member" instead of on the right as if they were yours.
- **Preview attachments before sending (CB-85).** Click an attached image in the composer to see it at full size; the previous and next buttons, or the arrow keys, step through the other attachments, and Escape closes. A text file shows its text, read-only (the first 256 KB of a long one), and any other file shows its type and size, with Download. Images in sent messages open in the same viewer.
- **Issue areas and a wider issue (CB-76, CB-82).** Issues have two new areas, Web chat and Homepage. Report issue on a chat page picks Web chat for you, and a socio's filing that mentions the web chat or the home page gets that area. Existing issues keep their areas. An open issue uses more of a large screen: up to 1440 px wide on full HD and larger, with a wider fields column. On tablets and phones the fields sit below the description, in one scroll, with nothing wider than the screen.
- **A page for each schedule (CB-88).** A schedule's title under Schedules & jobs, and "Details and past runs" on a task under Scheduled & activity, open a page that says what it is for, what it does and what it has done. Its purpose (the goal, or the prompt) is Markdown at the body's sizes, folded when long. What it does: the socio, the cadence in words ("Every weekday at 09:00", crons too), the next three runs in your time, its time zone, its chat, the approval policies its runs act under, and its status (active, paused and why, completed or canceled), with Run now, Pause, Resume and Cancel. What it has done: its runs, newest first, ten at a time with Load more, each with its status, start, how long it took, the start of its answer or its error, and links to its turn in the chat and to what it filed, commented on or voted for on the board. A goal's schedule also shows the goal and its latest progress note. Only your own. The task card under Scheduled & activity shows the prompt the same way, under a normal-sized title. Issues have a Schedules area; Report issue on the schedules pages and on Scheduled & activity picks it for you.
- **Archive chats.** The chat menu has Archive, between Rename and Delete. An archived chat leaves your sidebar, the ⌘K palette and Home, with "Chat archived" and Undo; nothing is deleted. Its link still opens it, with "This chat is archived" and Unarchive. Account → Archived chats lists them, with Unarchive and Delete. Scheduled tasks in an archived chat keep running.

### Changed

- **A roomier composer on phones (CB-97).** On a phone, and in a narrow chat panel, the message box now has a full-width row of its own, with the link, attach and mic buttons and Send in a toolbar under it, so the placeholder and what you type use the whole width. Wider screens keep one row. The new-chat composer starts at one line, with attach at the start of its toolbar and the model and Send at the end.
- **Learning on the new components (CB-95).** The Learning page (Skills for members) is built on the app's shared components and looks as it did, in light and dark. A few things that were off are fixed: on a phone the containers sit above the selected one instead of squeezing it off the screen; "Analyze now" no longer wraps onto two lines; a proposal's name is as easy to read and click as a published skill's, and says whether its review is open; the container counts are plain text instead of a shaded bar; the delivered revision is a compact picker next to "Deliver"; and the primary buttons use the app's mint, as the rest of the app does. Editing a proposal's SKILL.md on a phone no longer zooms the page in (CB-96).
- **Runs, Activity and Memories on the new components (CB-95).** The Runs page's list of turns is now the app's shared table and looks as it did. On a phone it scrolls sideways in its own frame instead of pushing the whole page wider than the screen. The status filter is the same menu as on the Dispatch tab, and the socio's name next to a conversation is 12 px, no longer 10 px. Scheduled & activity looks as it did too. On a phone its search box uses 16 px text, so an iPhone no longer zooms in when you tap it, and the task card's buttons and footer are 12 px, no longer 10 px. Memories looks as it did, except for Add memory: it is now the app's mint button, like New chat on Home, instead of the old blue.
- **Settings are pages now (CB-95, CB-18).** The Settings dialog, the Account dialog and the Telegram dialog are pages under `/settings`, with a section nav: Workspace (General, People, Service accounts, Platform) and Account (Profile, Inference, Archived chats, Connected agents, Telegram). Their address shows in the browser, Back works, and a reload stays on the page. Everything that opened them opens the right page: Settings & setup, the account menu's Account item, the Telegram item, "Open Account → Inference" in a chat, and the Settings button in a Space; `/settings` opens General. A socio's settings stay a dialog, as wide as before, on the new components; its Archive button now sits on its row, and its approval policy and data grant links are underlined. On a phone the fields are 16 px, so iOS no longer zooms in, and Platform no longer scrolls sideways.
- **Chat on the new components (CB-95).** The chat view, its composer, the new-chat page, the voice call and the page's chat panel now use the shared components and color tokens, and look as before in light and dark. A few things that were off are fixed: the model picker and buttons no longer cover the socio's name when the chat is narrow (beside the computer pane, in a page's chat panel); the page's chat panel shows its whole composer; the minimized call is a small card again and stays on screen on phones, as does the open call; the round send button on a new chat's phone layout is round; the send button no longer turns blue on hover; and a focused composer shows a quiet teal border instead of a blue ring over its note. On phones the message box, the source link and the model pickers use 16 px text, so iPhones no longer zoom in when you tap them (CB-96).
- **Spaces on the new components (CB-95).** A Space's library (its pages as cards or rows, search, the sort menu and the page outline) and its "Page not found" and "This page was deleted" notices use the shared components and color tokens, and look as before in light and dark. In the list view on a phone, the Delete button no longer sits on top of a page's first line, and a focused page card shows the app's teal ring instead of a blue one.
- **Pages on the new components (CB-95).** A page's header, its formatting toolbar, the ⋯ menu, the / block menu, Move page, the save notices, the page chat box, dataset views and the page review card in a chat use the shared components, and a page reads and writes exactly as before. In dark mode a page's text, quotes, code, tables and links take their colors from the app's theme. A few things that were off are fixed: a dataset view's fields use 16 px text on phones, so iPhones no longer zoom in when you tap them; the review card's Approve and Open page buttons are the app's mint, and its focus ring is no longer blue; the / menu highlights the block under the pointer.
- **The old stylesheet is retired (CB-95).** The styles the views used before they moved to the shared components are gone, and nothing looks different. What is left is labeled with the screens that still use it: sign-in, the chat's messages, the computer pane and the research brief. The app's stylesheet is 60 kB smaller (12 kB compressed). One fix on the way: typing / in a page no longer puts the slash in a tall box above the block menu; it stays a plain character in the line.
- **Socios can file more each day.** A socio may now make 50 capability requests and board filings a day, and 50 may be made for one person, up from 5 and 10; comments and votes each count separately against the same limits. An admin can change both in **Settings → General → Socio filing limits**; `DOT_REQUESTS_PER_DOT_DAILY` and `DOT_REQUESTS_PER_USER_DAILY` set the starting values.

### Fixed

- **Computers have Git (CB-130).** A socio's computer had no `git`, so `git clone` of a public repo failed with "git: command not found". The computer image now includes the Git CLI and its CA certificates, and its build fails if `git --version` does not run. The image is now `company-brain-computer:b6932d3-browser-limits-git`: rebuild it, set `COMPUTER_IMAGE` to that tag in the computers stack, then Stop and Start each computer to get the new image.
- **A goal waiting for your approval shows its card in the chat (CB-131).** When a socio set a goal that needed your approval, `goal_set` returned the request wrapped in another result, so the chat did not recognize it and showed no Approve and Deny card, in the live turn or after a reload; asking again then created a second request, and both were approved as duplicate goals. The card now shows for these requests, including chats saved before this fix, and a socio that asks again for a goal already waiting for approval gets that same request back, not a new one.
- **Long tasks end with a status, not silence (CB-127).** A socio's turn was cut off after its fifth model round (its tenth with learned skills), right after a tool result, so step-by-step browser or computer work ended with "The current turn returned no response" and no reply at all. A turn may now use 30 rounds (`DOT_MAX_MODEL_ROUNDS`, or **Settings → General → Socio replies** for an admin; five more when the socio has learned skills), and the turn time limit (`TURN_TIME_LIMIT_SECONDS`) still bounds it. When the rounds run out, the socio gets one last round without tools and says what it did, where it stopped and what is left, so you can ask it to carry on. Traces get one `socio.loop-end` event per turn saying how it ended (completed, round cap, time limit, output limit, error, stopped or waiting for you), with the rounds run and the cap.
- **A tool call cut off by the model's length limit no longer fails the turn (CB-126).** When a socio wrote a large file in one call, the model's output limit could cut the call off, and the turn ended with "Socio could not complete this request". Now the cut-off call never runs (not even a part of it), the socio is told to write in parts (`computer_files_write` with `append`, or several smaller calls) and carries on. If it happens again in the same turn, or a reply is cut off before any of it was written, the turn ends with a message that says so. The file-writing tools and the socio's instructions now say to write large files in parts. This works for ChatGPT plans (`response.incomplete`) and for OpenAI-compatible models (`finish_reason: "length"`).
- **A socio's browser no longer gets stuck for good (CB-125).** When a computer's Chromium died without the computer noticing, closing it never finished, and every snapshot and screenshot after that waited 70 s and failed until someone restarted the container; shell and file tools kept working, and the computer still looked healthy. Now the computer gives a close 10 s and then kills the browser, checks that a browser answers before using it, and starts a new one when it doesn't (a page that is only busy running its own script keeps its browser, tabs and sign-ins), and its health says when the browser is stuck. Snapshots and screenshots give up after 20 s. When the browser is stuck, the socio is told to have the computer restarted (Stop computer, then Start computer, in its Computer panel), and its browser calls fail at once for a minute instead of each waiting out the limit. Each computer also gets an init process, so the processes a dead browser leaves behind are cleaned up. This needs the new computer and supervisor images, and each computer stopped and started once to pick them up.
- **Updates no longer break open chats (CB-108).** While the server finishes running turns before a restart, the app keeps working: pages, reads, live updates and writes are served as usual, and only new turns, dispatch runs, voice calls and learning analyzes are refused, with 503, the code `draining` and `Retry-After`. A message sent then shows "Socio is updating. Your message will send as soon as it’s back." instead of an error, and is sent once the next server is up (`/healthz` answers and isn't draining), asked with backoff from 1 to 10 seconds. A turn cut off as the server went away is never sent twice: the chat reconnects first, and if the server had the message it shows what it stored. Stop ends the wait and puts the message back in the box when the server never took it, and stops the reply once the chat is back and streaming it. After 10 minutes without hearing from the server it gives up the same way; a message the server may have stays shown, never offered to send again, until a reconnect shows whether it arrived; if it didn't, it leaves the chat and goes back in the box. Approving a page review as the server starts draining no longer counts the message as unsent (it was the run carrying on after the review that was refused): the message stays, and once the chat is back the review is open again to approve. A chat with a stopped reply in it no longer loses every later turn when it reconnects: the stop was stored with an end the browser rejected, which ended the replay there. A chat opened while the server is away connects on its own when it is back, and the shell shows "Socio is updating. Reconnecting…" rather than "Failed to fetch" or a 502, polling with the same backoff. When the browser says it is offline, the shell and the chat say "You’re offline. Reconnecting when you’re back online." instead, and ask again as soon as it is back online; a message sent then goes once it is. A page whose code fails to load in the gap reloads only once the server answers, so the installed app never lands on the proxy's error page. The service worker still keeps no cache.
- **Enter sends on a Windows desktop (CB-115).** In the new-chat message box, Enter, Ctrl+Enter and Shift+Enter all added a line break: that box had no send key at all. And on a computer whose touch screen made the browser report a coarse pointer, the chat's own box treated it as a phone, where Enter adds a line. Now Enter and Ctrl+Enter (Cmd+Enter on a Mac) send and Shift+Enter adds a line, in both boxes; a Windows, Mac, Linux or ChromeOS computer is never treated as a phone, and an IME choosing a candidate never sends. On phones Enter still adds a line, and Ctrl+Enter sends.
- **Media keeps its layout with long folder names (CB-117).** A long folder name, such as a UUID, no longer runs past the folder list into the page: it ends in an ellipsis, with the full name on hover. The breadcrumbs stay on one line, folding earlier folders into a ⋯ menu when the path is deep, the folder tiles fill the width, and the page no longer scrolls sideways on a phone.
- **An issue link on its own line is a card again, whatever a socio puts after it (CB-118).** Since CB-104 a link is a card only when it stands alone, and a socio that wrote "[Open CB-117](…) ↗" got the inline link with a status badge instead, on every screen: the arrow counted as words. Anything after or between issue links with no letters or digits in it (arrows, brackets, emoji, punctuation) is now dropped, and the link shows as its card. A link followed by words stays inline.
- **Closing an issue you opened from a chat takes you back to the chat (CB-119).** An issue link in a socio's reply opens the issue over the Issues board, and closing it left you on the board. It now goes back to the chat you clicked it in, as closing an issue opened from the board goes back to the board. An issue link opened in a new tab or typed in still closes to the board.
- **The socio chat header follows the workspace layout (CB-120).** On a wide screen the socio's header sat centered in the message column, far from the page edges. It is now one row across the workspace, like Issues: the socio and "Here with you" at the start, the model picker and the file, history and call buttons at the end, with the same edges and top space. Messages and the composer keep their readable column, and the phone header and the page panel's chat are unchanged.
- **Long lines no longer widen the chat on phones (CB-107).** A long URL or line of code in an approval card or a message pushed the whole chat wider than the screen and cut it off at both sides. Long words and URLs now wrap, and code blocks scroll sideways in their own box.
- **An issue link in the middle of a sentence no longer leaves its full stop on a line of its own (CB-104).** A socio's reply showed every link to an issue as a card, which breaks the line, so "added to CB-95." put the "." under the card, and a sentence after a link could start with ". The…". A link is now a card only when it stands alone: its own paragraph or list item, with nothing after it but punctuation, which is dropped. In a sentence it stays a link, with the issue's status beside it and its title on hover, and the text flows on.
- **The chat composer and header fit an iPhone (CB-97, CB-100, CB-102, CB-103).** The message box grows with what you type, up to 40% of the visible height on a phone and half of it on wider screens, then scrolls inside itself with the line you are typing in view; it fades at the top while earlier lines are hidden. Before, it showed two lines and scrolled the rest out of sight. The send and stop buttons stay round, and the new-chat composer no longer squeezes them out of its border. The model picker is quiet small text with a chevron, as wide as its name and cut short when long; it opens the same list. On a phone the conversation header is one row: the socio, its name and status, then the model and the buttons, so messages start about 65 px higher. The page chat panel keeps its actions above the socio. The app is now as tall as what is visible, above the keyboard too, and the page itself no longer scrolls, so you can no longer scroll past the composer into blank space.
- **The iPhone app no longer zooms in and scrolls sideways (CB-96).** iOS zooms in on a text box, menu or editor whose text is under 16 px when you tap it, and the installed app stays zoomed, so the page then scrolls sideways. The chat composer and its model menu, page search and sorting, the page chat, Activity's search, Approvals, the socio settings, rename boxes and the search palette were all smaller than that. On touch screens every field's text is now 16 px (desktops are unchanged), and pinch-zoom still works. The Platform page and a socio's admin page also no longer run wider than a phone screen.
- **The dispatch panel notices a run that ends before its first check (CB-93).** A run that was already over when the issue's panel first read its log stayed "active" for about 90 seconds, and the agent's comment showed only after a reload. The panel now treats it as finished at once: it shows the result, toasts it and reloads the issue.
- **Parallel tool calls without an index run as separate calls (CB-92).** Some OpenAI-compatible servers stream several tool calls in one reply without numbering each one. Their names and arguments ran together into one call with invalid JSON, and the turn ended with an error. Each new call ID now starts a new call, so every call runs with its own arguments.
- **Page titles sit closer to the header (CB-91).** Module pages and the Space library no longer leave a band of empty space between the breadcrumbs and the page title, or below the title: content starts about 60 px higher on a desktop and 40 px on a phone. Every page now starts at the same distance under the header (24 px on wider screens, 16 px on phones), Home and Issues included, and on module pages the content follows the title at one distance too (24 px, 20 px on phones). Titles, colors and buttons are unchanged.
- **Lighter board and Space updates (CB-71).** When something changed, the Issues board downloaded every issue with its description, and an open Space every page with its text. They now get each item's title, fields and a short excerpt; an issue's description and a page's text load when you open them. On a 3,000-issue workspace the board's update went from 683 kB to 178 kB (gzipped) and a 167-page Space's from 121 kB to 15 kB. The board's search still finds words anywhere in a description: matches in titles and excerpts show at once, the rest a moment later from the server. Service-account keys get the same lists; read one issue or page for its full text.
- **Home fits the window.** Home no longer runs off the right edge or scrolls sideways. A long chat title, such as a link, pushed the At a glance and Recent conversations column past the page; it is now cut short with an ellipsis. The page stays centered at up to 72rem, and its apps and At a glance sit side by side when there is room and stack when there isn't, with the sidebar open or collapsed (CB-77).
- **Page drafts for review no longer stay on "Preparing your draft…" (CB-81).** A draft the card could not read, such as one without a Space, with an extra field or longer than 20,000 characters, waited there for good, with Approve grayed out. A draft without a Space now goes where `create_space_page` would put it: the current page's Space, else the socio's default destination. Drafts can be as long as any page. A draft that still can't be saved shows what it has and why, with Send back, which tells the socio what to fix. With two drafts in one turn, the second says it opens once the first is decided.
- **Dispatch smoke with the fake model (CB-70).** The fake model (`tests/fixtures/serve-fake-model.ts`) answered a socio dispatch at once, so the run ended before the issue's panel could watch it and the `dispatch` smoke scenario timed out. A dispatch of the smoke's issue now gets its triage note over about 8 s, with token usage, and the smoke passes against it.
- **Seeded Media has its files (CB-69).** The bench's seeded workspace (`tests/fixtures/seed-workspace.ts`) wrote media rows without contents, so the Media page on it logged a 404 for every thumbnail. It now stores a tiny real file of each type (PNG, JPEG, PDF, Markdown, CSV) through the data space, as an upload does. Seeding takes about 15 s longer.
- **No more 429s for the passkey list (CB-68).** Every page load asked Better Auth for your passkeys, to decide whether to suggest adding one, and a few reloads within a minute hit its rate limit, with errors in the console. The sidebar now asks once, right after you sign in without a passkey (by password, a link or a provider), and keeps the answer for that tab. The account dialog still lists your passkeys when you open it.
- **Team topics.** Opening a Telegram team topic no longer shows "Conversation not found." The chat asked for the topic's computer capture, which only a chat's owner gets, and nobody owns a team topic. It now asks only in chats you own (CB-73).
- **Deleting an issue stops its agent runs.** A dispatch run that is queued or running for an issue you delete is canceled. Its status says "The issue was deleted.". Before, a running one went on to the end, and its result wasn't posted.
- **Unreadable tool calls (CB-12).** When the model sent a tool call whose arguments weren't valid JSON, the tool ran with no arguments, the model was told a field was missing and sent the same call again, until the turn ran out of rounds or hit its time limit. Common slips (text after the arguments, a missing closing brace, arguments sent as a quoted string) are now repaired. Otherwise the tool doesn't run and the model is told its arguments weren't valid JSON, so it can try again once; a second unreadable call stops the turn at once with a short message. The server log names the tool, the arguments' length and a few characters from each end, never the rest.
- **Telegram files on another Bot API (CB-8).** With `TELEGRAM_API_ROOT` set (a self-hosted Bot API server, or the tests' fake), files sent to the bot are now downloaded from that server too. The Telegram package always fetched them from api.telegram.org, so the tests' fake Bot API couldn't cover attachments. Only the bot's own file downloads are redirected, and only while the channel runs.
- **Deleting a chat with scheduled tasks.** If the server fails partway through the delete, the chat's tasks can't keep running: the tasks are hidden first, then the chat. Deleting the chat again finishes the delete.

### Upgrading

- **issues migration 6** adds the table that records each socio filing (the socio, the person, the trigger). **workspace migration 9** adds the per-socio "File to the Improvements board" setting, off for every existing socio. Both are instant.
- **Indexes for the Socios page:** approvals migration 4, data migration 7, runs migration 2, schedules migration 6 and workspace migration 12 index the audit logs, job runs, goals, turns and chats by socio. Each is a single index build: seconds on a large database.
- **workspace migration 11** adds archiving to socios and each socio's own audit (`dot_audit`): who made, changed, archived and unarchived it. It is instant; changes made before it aren't in the audit.
- **issues migration 7** rebuilds that table with the filing's cause and the socio's owner. **workspace migration 10** adds each socio's owner; every existing socio stays the company's. **schedules migration 5** adds goals. All are instant.
- **workspace migration 6** adds a "renamed" flag to conversations. It is instant.
- **pages migration 5** builds the search index from your pages at the first start: a few seconds per 2,000 pages. The database and backups grow by about 3.6 times the pages' Markdown. An older build refuses the migrated database; to go back, restore the backup taken before the migration.
- **Audit and run history are kept.** Computer activity, web reads and domain operations keep every entry instead of the newest 1,000 per socio (500 operations). Job runs are all kept too: the newest 50 of each job keep their output, and older ones show "Output not kept for older runs." with their times, status and exit code. A job's runs list has "Load more" to reach them. The database grows by about 300 bytes per web request or computer action, about 100 MB a year for a socio making 1,000 a day.
- **computers migration 2, domains migration 2, schedules migrations 3 and 4** add indexes for the audit reads, the output stamp on job runs, and job run counts kept by triggers. They are instant.
- **Replacing a file keeps the old one.** When a file is saved over (by you, a socio, a job or the API), its previous contents are kept, hidden, as an earlier version. The file keeps its place, its id and its attachments in chats. Saving the same contents again keeps nothing. Earlier versions don't count toward anyone's quota; operators see them in "Deleted, kept" under Everyone's usage. Seeing and restoring versions is for the admin view, later. A file can't be replaced while its current contents can't be read (in S3 while S3 isn't configured, or sealed under a data key the server doesn't have), since that would lose them; save it under another name instead.
- **Folder renames don't stop halfway.** Renaming or moving a folder in Media moves all its files, its empty folders and the socios' access together, or, if anything fails, nothing at all. Before, a failure could leave some files and the socios' access on the old path.
- **Everyone's usage loads faster** for operators: one pass over the files instead of one per person (about 1 s to 15 ms on a 200-person workspace). No migration for these three.
- **Page edits keep earlier versions.** When a page's title or text changes, the version it replaces is kept, one per 10 minutes of editing by each person or socio. Nobody sees them yet: not in the page, search or socio tools; operators see how many are kept on the Platform page. They are for the admin view to come. Deleting a page keeps them.
- **pages migration 6** adds the table for those versions. It is instant. The database and backups then grow by about 5 kB per kept version of a 4 kB page: about 30 kB per hour of one person's editing.
- **Remove became Deactivate.** Under People, admins now deactivate a person instead of removing their account. A deactivated person can't sign in by any way, and their sessions end at once. The service account keys they made are revoked, their mini app sessions end, their schedules pause (kept), their subscriptions are disconnected, and their Telegram link stops acting for them. Their chats, files, pages, issues and comments are kept and keep their name. **Reactivate** lets them sign in again. Both are audited. `DELETE /api/accounts/:id` deactivates too.
- **auth migration 2** adds Better Auth's deactivation columns to accounts and sessions. It is instant; nobody is signed out by it.
- **Deactivation reaches further.** A deactivated person is no longer offered as an issue assignee, and can't be given a new issue. Issues already assigned to them keep their name, and the assignee picker marks them "(Deactivated)". Their job runs in progress stop, saying "Stopped: its owner was deactivated.". A queued agent run they asked for fails with "The person who asked for this run was deactivated."; a running one finishes. The auth command gets `deactivate --email …` and `reactivate --email …`, with the same guards, follow-ups and audit as People. Its `list` already marks deactivated accounts. No migration.
- **The same chat in two tabs (CB-74).** A message you send in one tab, and the socio's reply, show in your other tab on that chat without a reload.
- **An issue deleted in another tab.** The open issue says "This issue was deleted." instead of an error.
- **The Platform page, a dataset and an approval request keep up.** A change made in another tab, or while you were away, shows without a reload. A dataset deleted elsewhere says it isn't found.
- **data migration 5 and workspace migration 7** add indexes for a file's kept versions and for your chat list (about 0.6 ms less per sidebar refresh for 500 chats). They are instant.
- **workspace migration 8** adds the archive date and who archived to conversations. It is instant, and rows that are never archived don't grow.
- **pages migration 7** compresses the kept earlier versions of pages (about 3 times smaller on disk; they read back unchanged). It rewrites each kept version once, about 0.5 ms each.
- **Dataset upserts keep the rows they replace.** When an upsert changes a row, the old values are kept in the same dataset file, with who changed it and when; inserts and unchanged rows keep nothing. Nobody sees them yet (not describe, queries, views, exports or the Data page), and they don't count toward the quota. **data migration 6** is instant; each older dataset gets its history tables on its next write. Kept rows take about 1.35 times their size: about 54 MB a year for a socio upserting 1,000 rows of 110 bytes a day.

## v0.1.0 (2026-10-07)

The first team release of Socio, forked from OpenDots and running entirely on your own infrastructure: no CopilotKit Intelligence, no vendor accounts, no telemetry.

- Everyone signs in; Spaces, pages and socios are shared
- Talk to a socio on Telegram
- Socios learn skills from finished conversations
- Backups, a health check and Portainer stacks

### New

- **Accounts.** Everyone signs in. Spaces, pages and socios are shared; admins manage Spaces, socios, permissions and settings. Conversations, page conversations, scheduled tasks, memories and calls are private. This release uses mock auth (pick a configured user); Clerk replaces it later.
- **Telegram.** Talk to a socio from a Telegram group with topics, or by direct message. Link your account from the app with a one-time link. Topics are read-only team conversations in the app; direct messages are your own.
- **Automatic Learning.** Finished conversations in a socio's learning container become evidence. Your model proposes skills (threshold, daily, or on demand). Admins review them with their evidence and a diff, then publish, revoke or pin. Socios load published skills through CopilotKit's skill-delivery tools.
- **Search providers.** Web search goes through a provider interface: Parallel (default; keyless use is free and rate-limited) or your own SearXNG. Rate limits are reported to the socio instead of failing the turn.
- **Conversations without Intelligence.** The runtime runs in SSE mode with a durable SQLite runner: history, stop, crash recovery and automatic titles.
- **Operations.** `npm run backup` (consistent copies with retention), `/healthz`, an exit test (`npm run exit-test`), and Portainer stacks for a swarm deployment.

### Changed

- Slack and CopilotKit Intelligence are removed.
- The owner token is now a shared gate in front of sign-in.
- Data from the single-owner template moves to the first admin on first start.

### Known limits

- Mock auth: anyone past the owner token can choose any account. Keep deployments on trusted networks.
- One app replica (SQLite single writer).
- Computers have open internet access; an egress proxy comes later.
- Telegram channel posts and channel direct messages are not supported.
- Voice is planned for a later release (Chatterbox TTS and speaches STT).

### Upgrading

Back up, deploy the new image, and run the exit test. See the production checklist in [SETUP.md](SETUP.md#production-checklist).
