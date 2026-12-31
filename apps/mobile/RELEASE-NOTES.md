# Socio app release notes

What each TestFlight build asks testers to check, newest first. Each upload sets its entry as the
build's "What to Test" in TestFlight (AGENTS.md, Versions). An entry is `## <version> (build <number>,
<YYYY-MM-DD>)`, or `(build pending)` until it is uploaded, then a short **What to test** list in plain
words, grouped by screen.

## 0.2.24 (unreleased)

One date range over a whole dashboard, for dashboards that have one, a chart's figures when you tap it, and tables that never cut a figure.

**What to test**

Dashboards with a date range (on a draft dashboard without one, ask a socio: "Give this dashboard a date range.")

- Open it: a button over the figures names the range and its days, for example "Last 30 days, Nov 30 – Dec 29, 2026".
- Tap it and choose Last 90 days: the sheet closes, and the line under the button says which dates the figures are still for until the new ones are there. Blocks with dates of their own say so under them.
- On a server with the quarters, the list also has This quarter and Last quarter. Choose Last quarter: the days beside it are the whole calendar quarter before this one.
- Choose your own dates with From after To: Apply is off, and a line says why. Put them right and tap Apply. Try it at the largest text size too: you can scroll to Apply.
- On an iPhone, tap From, then To: each time the calendar comes into view under the sheet's title, with Cancel and Save. Scroll while it is open: it stays where you put it.
- Turn on airplane mode and choose another range: the button goes back to the range before it, and Try again is there. Turn airplane mode off and tap it.
- Open a dashboard without a date range: it looks as before.

A chart on any dashboard

- Tap a bar or a point: its month (or week, or region) and its figures show under the chart, and nothing below moves. Tap another one, then the same one again: the figures go away.
- Scroll the page with your thumb on the chart: no figures show.
- Where a balance's past figure was recorded before its month's last day, a tap says which day: "412 (Nov 28)". Where it wasn't recorded, a tap says why. Under the chart, only the first few of those days are listed.
- Try it at the largest text size and in dark mode.
- Find a line chart by week or month whose last one isn't over: the line's last step is dashed, for each line in it. A chart of whole months has no such step.
- Find a chart by names, such as regions or customers, with long ones: no name under it is cut off at the chart's edge, and no two run into each other. A name over 14 letters is shortened with "…", and where there isn't room for all of them, some are left out, and a tap on the bar says its whole name.
- Find a chart that runs over New Year: the first name under it for each year says the year, for example "Nov 2025", "Dec", "Jan 2026". No two names read the same.
- Find a chart or a table by quarter: each is named by its months, for example "Apr – Jun 2026", not only "Apr 2026".
- With VoiceOver or TalkBack, select the chart and swipe up or down: it says each month with its figures.

A table on any dashboard

- Find a table with more columns than fit, and swipe it sideways: it comes to rest on whole columns, with no figure cut, and the names on the left stay in place. A shade at the edge shows that there is more.
- Find a table with long names, such as customers: a name takes up to two lines, with its figures beside the first. If it still ends in "…", open the row: the whole name is at the top. In a table whose rows don't open, tap the row to see it whole, or how its figures are worked out, which names it.
- Start a swipe up or down on the table: the page scrolls as usual.
- Turn on airplane mode, open a row, and close the dashboard. Turn airplane mode off and open the dashboard again: the row is still open, also when someone gave the dashboard another title meanwhile. When they changed what the table is grouped by, no row is open.
- At the largest text size, each name stands above its figures, and both can be read whole. Open a row, if the table has rows that open: it looks the same inside.
- Open a row, then turn on airplane mode. Close the row and open it again: its figures are still there. Open another row: it says it couldn’t reach the server, with Try again. Turn airplane mode off: the row fills in by itself, or tap Try again. Close the app and open it: the same rows are open.
- With VoiceOver or TalkBack, go through the rows of a table that scrolls sideways: each says its name first, then its figures.

Where the app opens again

- Open a list from More, such as Memories or Media, close the app fully and open it again: the list is there with More chosen in the tab bar, and Back leads to More. Open Memories from its tile on Home instead and do the same: Home is chosen, and Back leads to Home.
- If you can have an admin turn Dashboards off: do it while you have the Dashboards list open. Go to another app and back: the page says it isn't available. Close the app fully and open it again: it opens Home.

Dashboard settings with two dates

- They are named From and To and read like "Nov 30, 2026", and there is no ✕ beside them any more (it did nothing). Pick a From after To: a line says why it isn't used, until you put it right.
- At the largest text size, the sheet's title stays small enough to leave room for the settings under it. Other sheets with a title do the same, and Done beside it is no larger than the title.
- Still at the largest text size, invite someone to a room: Member and Admin are two rows in your text size, with a check on the chosen one.
- Still at the largest text size, find a button whose words take two or three lines, such as "Add and make a password link" when you invite someone to the workspace: every word is whole inside it.
- Still at the largest text size, look at buttons with an icon, such as Continue with Google when you sign in, and at a dashboard's date range: the icon has grown with the words. A button with only an icon is still round.

## 0.2.23 (build pending)

Publish, return to draft, unshare and share a dashboard from the phone, and sheets that open tall enough for what they hold.

What works depends on your workspace's server. Return to draft, Unshare, Share to a Space, and checks that stop a publish or a share need Socio 0.79.0 or later. On 0.78.0 or earlier you see only Publish on drafts you may publish: there is no ⋯ menu, and Publish doesn't stop on failing checks.

**What to test**

Dashboards

- Open a draft dashboard you may publish: Publish shows on its screen. Tap it: Socio asks first and says who will see it, for example "Everyone in <Space> will see it." or "Only you will see it." for one in no Space. With Socio 0.79.0 or later it gives a count, such as "3 other people in <Space> will see it." Publish it: "Published." shows, and the list behind it changes at once.
- The rest needs Socio 0.79.0 or later. On a dashboard in a Space that you may change, ⋯ in the top bar has "Return to draft" and "Unshare from <Space>". Each asks first and says who loses access. Confirm: "Returned to draft." or "Unshared. It’s in your own list now."
- On a dashboard of yours in no Space, ⋯ has "Share to a Space…". Its sheet lists the Spaces you edit, oldest first. Choose one: it says how many people gain access, and how many of them can't read all of its data. Share: "Shared to <Space>."
- If a published dashboard's checks must pass first and don't, Socio says it wasn't published or shared, and lists the checks to fix with their figures.
- If someone else changed the dashboard while you had it open, Socio says so and shows it as it is now.
- Cancel each question instead: nothing changes. On Android, Back or a tap outside the question also cancels it.
- A dashboard you may not change (someone else's) has no ⋯ and no Publish.
- Turn on airplane mode and try any of them: Socio says it couldn't reach the server, and nothing is sent later. The dashboards list's note reads "Offline. List last refreshed <time>."

Sheets (iPhone)

- A sheet whose content doesn't fit opens at full height, so its buttons are in reach without dragging it up. Try a page's Move sheet in a workspace with many Spaces, and try it at the largest text size (the phone's Settings, Accessibility, Display & Text Size, Larger Text).
- Open a sheet with a text field, such as Add memory, at the largest text size and type a long text: you can still scroll to Save and Cancel with the keyboard open.
- A short sheet still opens at half height.
- On Android sheets are as before.

Move (pages)

- A page's Move sheet lists Spaces oldest first, as the web does. Its rows are a little taller.

## 0.2.22 (build 5906, 2026-12-25)

The buttons at the end of the top bar on iPhone in the same order as on Android, and going back from the email code screen stops that sign-in.

**What to test**

Top bar (iPhone)

- In Home, your account picture is at the edge of the top bar, with ⋯ just inside it. In 0.2.21 the two were swapped. Tap each: the picture opens your account, ⋯ opens its menu.
- Open a room that has socios: its ⋯ is at the edge, and the socios' icons are just inside it. ⋯ opens the room's menu, and the icons open Members.
- In Home, open the Board as an admin: + (New issue) is at the edge, then Select. Tap Select: Done is at the edge, then Select all.
- Open a page: Edit is at the edge, then Ask, then ⋯, when the page offers them. In a dataset view: Views at the edge, then Options, then ⋯. In Media: New folder at the edge, then Upload. On a Space's Pages tab: Keep offline at the edge, then New folder and New page.
- Each button still does what it did before; only its place changed.
- On Android nothing changes: the same buttons in the same order as in 0.2.21.

Signing in

- Sign in with "Email me a code": type the code, and while it's still signing in, go back. Socio stays on the sign-in screen and doesn't sign you in a moment later. On a fast connection this is hard to catch; what matters is that going back never leaves you signed in.
- Sign in with a code the usual way: it signs you in as before.
- Sign in with your password: it works as before, and if your phone offered to save the password before, it still does.

## 0.2.21 (build 5675, 2026-12-24)

Menus that close when Socio locks, so nothing in them runs, and on older Android phones the lock's own fingerprint prompt back while Socio is locked.

**What to test**

App lock and menus

- In More, Settings, turn on the app lock ("Lock Socio with Face ID", or your fingerprint, passcode or screen lock).
- In Chats, long-press a chat so its menu opens (Rename, Delete), but don't pick anything. Put Socio in the background for more than a minute, then come back and cancel Face ID (or the fingerprint prompt): "Socio is locked" shows, and the menu is gone, not waiting behind the lock.
- Tap Unlock: the menu stays closed and the chat is neither renamed nor deleted. Long-press the chat again: the menu opens, and Rename and Delete work.
- Do the same with the menu at the top of a chat (open a chat and tap the socio's name): it closes when Socio locks, nothing in it runs, and after you unlock it opens again with a tap.
- With a menu open, switch to another app and come back in less than a minute: Socio doesn't ask to unlock, and the menu is closed. Open it again and it works.
- Prompts still work as in 0.2.20: in Chats, long-press a chat, tap Rename and type a new title, lock Socio the same way and unlock: the Rename prompt is back with what you typed.

Fingerprint unlock (older Android)

- On an Android phone older than Android 9 that has a fingerprint set up, turn on the app lock in More, Settings. Put Socio in the background for more than a minute, then come back: the fingerprint prompt shows over "Socio is locked", and your fingerprint unlocks Socio. In 0.2.20 this prompt could be missing on these phones.
- Cancel the prompt, then tap Unlock: the fingerprint prompt shows again and unlocks.
- On newer Android phones and on iPhone, the prompt is the system's own and was not affected: check that Face ID or the fingerprint still unlocks Socio as before.

## 0.2.20 (build 5668, 2026-12-24)

Prompts and confirmations that stay hidden behind the app lock and come back as you left them once you unlock, and a socio's chat steps in Socio's language on Android.

**What to test**

App lock

- In More, Settings, turn on the app lock ("Lock Socio with Face ID", or your fingerprint, passcode or screen lock).
- In Chats, long-press a chat, tap Rename and type a new title, but don't save. Put Socio in the background for more than a minute, then come back and cancel Face ID (or the fingerprint prompt): "Socio is locked" shows, and the Rename prompt and its text can't be seen or tapped.
- Tap Unlock: the Rename prompt is back with what you typed. Save renames the chat, and Cancel closes it.
- Do the same with a delete confirmation (long-press a chat, Delete): it's hidden while Socio is locked and back after you unlock, and Cancel and Delete still work.
- On Android, do the same with a date field's dialog open (a date field in a dataset's New row): it's hidden while locked and back after you unlock, and picking a date still sets it.
- With a prompt open, switch to another app and come back in less than a minute: Socio doesn't ask to unlock, and the prompt is still there with its text and works.

Chat steps (Android)

- In Settings, Language, choose Pseudo-locale (for testing). Open a chat where a socio worked and open its steps (like "Searched the web"): they show in the test language's accented letters, not plain English. Set Language back to Match my device: they're in English again.
- In Home, open Runs and a run: its tool steps change language too, while the screen's other words stay in English for now.

## 0.2.19 (build 5575, 2026-12-24)

Approvals that stay decided on the phone once they're settled on another device, on the web or by expiring, instead of showing as waiting again.

**What to test**

Approvals

- Have a socio ask for an approval. With the phone open on that approval, approve or deny it on the web: the phone shows it decided, without Approve and Deny.
- Do the same with the phone open on the Approvals list: the approval leaves the waiting list and the rows asking for your attention in Chats, and the badge goes down by one.
- With another approval waiting, put Socio in the background, decide it on the web (or let it expire), then bring Socio back: it shows decided everywhere, on the approval page, in the waiting list and on the badge. Its notification goes away.
- Close Socio completely and open it again: the approvals you decided elsewhere stay decided and don't come back as waiting.
- Approve on the phone still works: open a waiting approval and tap Approve, and it shows approved.

## 0.2.18 (build 5530, 2026-12-23)

Approval notifications that go away once the approval is settled, a Space or chat reopened at launch that stays put, New folder, Delete folder and Leave room that act only on the screen you started them from, Android's date dialog in Socio's language, and plain words for a socio's data and dashboard steps.

**What to test**

Notifications

- Have a socio ask for an approval, so its notification shows on the phone. Open it in the app and Approve or Deny: the notification goes away from the phone's notification list.
- With another approval waiting, approve or deny it on the web (or let it expire), then open the app: its notification goes away. On Android, with the app open or in the background, it also goes away when Socio's follow-up notification for that approval arrives.
- Tap the notification of an approval that's already settled: it opens the approval as before, then the notification goes away.
- After you approve, the approval stays approved and doesn't flip back to waiting for a moment.

Chats and Spaces

- Open a Space (or a chat), close Socio completely and open it again: it reopens that Space. Open something else in that tab, then wait for a tab's badge to change (a new message, an approval): you stay where you are. The Space doesn't open a second time on top, and the chat you're in doesn't switch back to the one reopened at launch.
- On Android, do the same, then change Socio's language (Settings, Language): you stay on the same screen.

Media and rooms

- In Media, tap New folder, name it, and go back before it opens: you aren't taken into the new folder. If you stay on the page, New folder still opens the new folder.
- Inside a folder, tap Delete folder and open another page before it finishes: that page stays open.
- Tap Leave room and open another chat before it finishes: only the room you left closes, not the chat you moved to.

Chat steps

- Ask a socio to make or change a dashboard or a view, or to look at your data: its steps say what it did, like "Made a dashboard", "Listed data sources" or "Tried a query", instead of "Used create dashboard".

Language (Android)

- With the phone set to Spanish (or any language but English), set Socio's language (Settings, Language) to Pseudo-locale (for testing): a date field's dialog shows English month and day names. Set it back to Match my device: the dialog is in Spanish again.
- Changing Socio's language doesn't restart it: the screen you're on stays, in the new language. Look for words that don't change or odd text.

## 0.2.17 (build 5486, 2026-12-23)

Room admins who invite and remove people and socios, Leave room for everyone, Upload, New folder and Delete in Media, Add photo in the page editor, People in Settings for workspace admins, and more dataset screens and the iPhone's calendar in your language.

**What to test**

Rooms

- In a room where you're an admin, open its members: Invite someone adds a person as Member or Admin. Each other person has Remove from room, or Take back invite if they haven't accepted yet. Removing a person doesn't ask first, as on the web. A socio that doesn't lead has Remove, which also turns down a socio someone asked for.
- If you're a workspace admin, a socio someone asked for has Let in. Tap it: the socio joins the room. Its "Asked for" note goes, and the list says it can answer in this room.
- Everyone has Leave room, in the members list and the room's menu. It always asks first. If you're the only admin and others are in the room, pick who becomes admin, then you leave. If you're the only person, it offers Archive room instead. After you leave, the room closes and is gone from Chats.
- Members don't see Invite or Remove. Offline, nothing is sent.

Media

- In More, open Media. Tap New folder and name it: it opens. Upload offers Photos, Camera and Files; pick a few: it says which file is uploading ("1 of 3"), and they show in the folder. Cancel stops the upload and the ones waiting.
- Inside a folder, its menu has Delete folder: it asks first, then removes the folder and everything in it. Long-press a file and tap Delete: it asks first.
- Offline, these say they need a connection and nothing is sent. If the connection drops during an upload, the file says it may have uploaded, with Try again and Dismiss.

Page editor

- While editing a page, tap Add photo and pick Camera or Photos: the photo goes into the page. It needs a connection. If you said no to the camera before, it offers Open Settings.
- On iPhone, the first time Socio asks for the camera, it says the camera is also used to upload to Media and add photos to a page.

People (workspace admins)

- In Settings, under Workspace, open People: everyone in the workspace, active first, then invited, then deactivated, with a search. Members don't see it.
- Tap Invite and enter a name, an email and a role: a password link comes back, with Copy and Share.
- Open a person: Password link, Send sign-in link (when they can get one), Sign out everywhere (asks first, then signs them out of every browser and device), and Deactivate, which shows what it would end before you confirm. A deactivated person has Reactivate.
- Under these are the person's devices, each with Sign out and Sign out and erase.
- Your own page sends you to My devices. On the workspace owner's page, other admins only have the sign-in link. Offline, these say "Needs a connection".

Language

- Nothing should change in English, except that the type menu of a column with no type now says "Types this column takes". If Settings offers a Language choice, pick a language other than English: a view's filter conditions (like "Room is not North" or "the past 3 days"), Field settings, New row and a date field ("Choose a date", Clear, and on iPhone Cancel and Save) speak it. Look for blank words or odd text like "app.datasets.new-row.save".
- On iPhone, with the phone set to Spanish (or any language but English), open a date field: the calendar's month and day names are in English, Socio's language, not the phone's. On Android, the date dialog still follows the phone's language.

## 0.2.16 (build 5422, 2026-12-23)

An app lock with Face ID, fingerprint or your passcode, My devices and Sign out everywhere in Settings, Space editors who approve memory and manage a Space from the phone, Board admins who triage and delete issues and files, dataset links that open in the right Space, dashboard tables that fit the screen, and dataset problems said in your language.

**What to test**

App lock

- Open Settings: an App lock section offers to lock Socio with what your phone has (Face ID, Touch ID, your fingerprint, face unlock or your passcode). Turn it on: the phone asks you first. Close Socio and open it again, or leave it for more than a minute and come back: Socio shows that it's locked, and the phone asks for Face ID, your fingerprint or your passcode right away, without a tap. Leave it for less than a minute: it doesn't ask.
- While the lock is on, open the app switcher: Socio's preview shows the lock cover, not your screen.
- If you cancel or unlocking fails, Socio stays locked and says "Still locked. Tap Unlock to try again." Tap Unlock: the phone asks again, and you can use your passcode there.
- If a workspace on the phone requires the app lock, it's on and can't be turned off; Settings says which workspace requires it. If the phone has no passcode or screen lock, Socio says it can't lock, with Check again and Remove from this device.

My devices

- In Settings, under Account safety, open My devices: every device signed in to your account is listed, this phone first and marked "(this device)", with how it signed in and when it was last seen.
- Pick another device in the list and tap Sign out this device, or Sign out and erase. It asks first; Cancel leaves it as it was.
- On this phone, Sign out asks first and says what the phone would lose, including anything not sent yet.
- Sign out everywhere asks first, then signs out every device and browser, this phone included.

Spaces

- If you edit a Space, its waiting memory proposals have Approve and Reject. Tap one: the memory updates.
- A Space now has a Settings tab next to Pages, Memory and Radar. Editors can rename the Space, change a person's role (Editor or Member), remove a person (it asks first) and add people from the workspace. Who sees the Space shows there; change it on the web.
- If you only read the Space, Settings shows its people and who sees it, with nothing to change.
- Offline, these say "Needs a connection" and nothing is sent.

Board (admins)

- Open an issue with a waiting triage proposal: Apply and Ignore are under it. Tap one: the issue's fields update right away.
- Delete issue asks first, with Keep. After you delete it, the issue leaves the Board and you go back to where you opened it.
- Delete a file on an issue: it asks first. Whoever uploaded a file can delete it too.
- Members don't see these. Offline, they say "Needs a connection". Linking issues still happens on the web.

Datasets

- Open a dataset link that doesn't name a Space, for a dataset in a shared Space: it opens in that Space. In 0.2.15 it said the dataset isn't here unless it was in Private.
- A link to a dataset you can't read still says it isn't here.
- Make a cell edit or a new row the server refuses, such as a title that's too long: the reason is said in the app's words, in your language, not the server's English.
- In a view's Sort options, a sort's Ascending or Descending now sits under the field's name, so long names stay in view.

Dashboard tables

- On a phone-sized screen, names in a dashboard table stay on one line and end in "…" when they're too long, with the Unverified tag under the name. A table with two figure columns fits without scrolling; wider ones still scroll sideways, and on Android a scroll bar shows that they do.

Language

- Nothing should change in English. If Settings offers a Language choice, pick a language other than English: a dataset view's screen, its Filter, Sort, Group and Fields options, a row's sheet and the save and conflict sheets speak it. Look for blank words or odd text like "app.datasets.view.title".

## 0.2.15 (build 5235, 2026-12-22)

Dataset views that say when a dataset is being made ready for them, dashboard charts that no longer close the app over very large values and keep the numbers on their side readable, Dates and Last in a dashboard's period setting, and a Space's untitled pages named and sorted in your language.

**What to test**

Dataset views (needs a server on 0.70.0 or later)

- Right after the server is updated, open a view of a large dataset. While the server makes the dataset ready for views, the screen says "Getting this dataset ready for views" with how far along it is, and the percent goes up by itself. When it's done, the rows show without a pull. In 0.2.14 it said "Couldn't read this view" and waited for a pull.
- If the phone already has a copy of the view, the copy shows with the same line in a banner above it.
- In a board view, a column that isn't ready yet shows the same line over the board.
- Go to another tab and come back: the line is still there until the view is ready.
- If the server is low on disk space, the view says the dataset can't be prepared because the server is low on disk space, and it doesn't try again by itself. Pull down to try again.

Dashboard charts

- A chart over very large numbers draws instead of closing the app. If its values are too large to draw at all, it says "These values are too large to draw as a chart.", and a screen reader says so too.
- The numbers on a chart's side stay short, readable and different from each other: very large or very tiny values show like "8.9E22" or "1E-100", and close values get as many digits as they need. The side widens to fit them, so none is cut off. Money keeps its currency sign.
- Very large figures in tiles and tables show in short form instead of every digit.

Dashboard settings

- Tap a period chip at the top: besides the named periods, the list offers Dates and Last. Dates has From and To day fields, starting at the last 30 days. Last has How many and a unit (days, weeks, months, quarters or years), starting at 30 days. Change them: the figures change to match.
- A period that isn't one of the named ones, such as the last 30 days, shows as Dates or Last, checked, with its days or count and unit under it. In 0.2.14 nothing was checked and it couldn't be picked again.
- In Last, type a new count and tap a unit right away: both are kept (type 7, tap weeks: last 7 weeks).

Language

- Nothing should change in English. If Settings offers a Language choice, pick a language other than English: in a Space, pages with no title say "Untitled page" in that language and are sorted by that name, and so do the page lists in Move. In Recent, a parent page with no title, in a page's trail, says it too.

## 0.2.13 (build 4714, 2026-12-07)

The Factory app (Socio: Factory) has its own icon: Rulo, the lizard.

**What to test**

Factory app icon

- Look at the app on your home screen: the icon is Rulo, the lizard, on the dark screen color.
- Open the app: the splash screen shows Rulo on your phone's screen color (dark in dark mode, light in light mode).
- Everything else works as in the previous build.

## 0.2.14 (build 4881, 2026-12-14)

Approval requests that reach you as notifications, a menu for the socio at the top of a chat, Plugins now called Extensions, New issue and New room that make room for the whole keyboard on Android, and more screens reading their words from translation files.

**What to test**

Approval notifications (needs a server on 0.64.0 or later)

- Ask a socio for something that needs your approval: a notification says the socio needs your approval, and the Approvals badge goes up. Tap it: the request opens.
- Approve or deny it on another device or in the web app: the badge goes down. The notification you already received stays in your notification list; tap it and it shows the approval as settled.

Chats

- Open a chat and tap the socio's picture and name at the top: a menu opens with New chat with the socio, Open socio page and Model (and Socio settings if you own the socio or are an admin). Try each one. Model opens the same model list as before. While the socio is still replying, Model is dimmed and says you can change it once the reply is done.

New issue and New room (Android)

- Open the Board, tap New issue, cancel, and tap New issue again. Tap Title, then Description, and type a few lines: what you type stays above the keyboard. In 0.2.13 the form made room for less than the keyboard's height when it opened this way.
- Do the same in New room (Home, Rooms) with Name: it stays above the keyboard.

Extensions

- Open More: the page that was called Plugins is now Extensions, with the same page behind it.
- Open an issue, or start a new one, and tap its Components row: the list is titled "Extensions and apps" and groups its choices under All, Extensions and Apps.

Language

- Nothing should change in English. More screens now read their words from translation files: a page and its menus, the banner when a page changed elsewhere, a socio's page draft you review, a socio's own page, the page editor, Search and its "No results" message, the names of More's pages, the Unsent list, a dataset's screen and its pickers, and file uploads on a page. Look for blank words or odd text like "app.search.title" on those screens. Approval requests still read like "asks to create datasets".
- If Settings offers a Language choice, pick a language other than English: the screen that asks you to unlock, and Add a workspace, speak it. Then remove your only workspace from this phone (Remove from this device): Add a workspace goes back to your phone's language.

## 0.2.13 (build 4634, 2026-12-06)

The workspace switcher at the top left of every tab, and the issue comment box above the keyboard on Android.

**What to test**

Workspace switcher

- Open Chats, Spaces and More (and Search on Android): each shows your workspace's logo at the top left, as Home does. On iPhone its name and a small arrow are next to it; on Android the logo and the arrow. Tap it: the list of your workspaces opens. Pick another one, or close the list.
- With a long workspace name, the name is cut short with "…" and never covers the buttons on the right or the page title.
- Open something inside a tab (a Space, a page, a chat): the top left shows Back there instead.

Issues (Android)

- Open an issue you've opened before and tap the comment box: the box and Send stay above the keyboard. In 0.2.12 the keyboard could cover them.

## 0.2.12 (build 4619, 2026-12-05)

Dashboards on the phone, the rest of the dataset views in the app, and fixes for links and the keyboard on Android.

**What to test**

Dashboards (if your workspace has Dashboards)

- Open More, then Dashboards. Your own dashboards come first (a draft says "Draft"), then each Space's dashboards under its name.
- Open one: tiles, charts and tables show the latest figures, with "Updated" and a time at the top.
- Tap a setting chip at the top and pick another period or option: the figures change to match. Open the same dashboard on another device: your choice is still there.
- In a table whose rows have an arrow, tap a row: it opens to show that row's detail. Tap it again to close it.
- A table with many columns scrolls sideways, and its total row moves with it. No figure is cut off.
- Pull down to refresh.
- Turn on airplane mode and open the dashboard again: it shows the last figures with "Offline. Showing the last run, from" and the time.
- A block over data you can't read says so instead of showing figures.

Datasets (on a workspace that has dataset views turned on)

- List, board, calendar and gallery views now open in the app, alongside table views. They no longer say "Opens on the web".
- List: each row is a card with its title and fields. Tap a card to open the row.
- Board: the column chips at the top show their counts. Swipe them to the end: any hidden columns come after "Hidden columns", and tapping one shows its cards. In a column with more than 50 cards, scroll down or tap Load more to see the rest.
- Board: press and hold a card and choose Move to…: pick another column and the card moves at once, with both counts updated.
- Calendar: it opens on today. Try Day, Week, Month and Agenda, with the Previous and Next arrows and Today. Tap an entry to open the row. Entries at the same time sit side by side.
- Gallery: cards show their cover picture, title and fields. A card with no picture, or with a PDF, shows a gray placeholder. Tap a card to open the row.
- Turn on airplane mode and open a calendar or gallery view again: it shows what you last saw. The calendar shows only the days it already read.

Links (Android)

- With Socio closed, tap a Socio link (for example in an email or a message), or tap one right after opening the app while it is still starting: it opens the right screen, not the last one you had open.

Issues (Android)

- Open an issue and tap the comment box: the box sits right on top of the keyboard, with no gap between them. With the keyboard down, it sits just above the tab bar.

Language

- Nothing should change in English. More screens now read their words from translation files: the Chats list and a chat, the Inbox, the attention rows, More, the banners at the top, Rooms and Approvals. Look for blank words or odd text like "app.chat.title" on those screens.

## 0.2.11 (build 4493, 2026-12-04)

Sign-in codes in boxes, like the web; select part of a message; and more of the dataset views from the web.

**What to test**

First open after updating

- The app rebuilds its saved copy of your workspace once, so the first open after updating may take a moment longer. After that it should open as fast as before.

Sign in with a code

- Choose Email me a code: the code has its own boxes (four, a dash, four). Type it, paste it or tap the keyboard's suggestion: it signs in when the last box fills, with no button. A wrong code empties the boxes and says how many tries are left. Try dark mode and a large text size.

Sign in with Google or Apple

- Continue with Google or Apple when your account's work email isn't linked yet: Socio emails a 6-digit code and says where it went. It signs in when the sixth digit is in. "Send a new code" waits 30 seconds; "Sign in another way" goes back.

Sign in with a passkey

- A workspace with passkeys shows a full-width "Sign in with a passkey" button above Apple and Google; one with company sign-in shows "Sign in with SSO". Check there is just one "or", and no such button on a workspace with neither.

Chats

- On Android, tap a link to a page in a socio's reply (for example a page in one of your Spaces): it now opens the page in the app, as it does on iPhone. A link to another website still opens in the browser, and pressing and holding a reply still shows its menu.
- Press and hold a message, yours or a reply, in a chat or a room: the menu has Copy, Select text and Share. Choose Select text: the message opens on its own, where you can select just part of it (for example only a link or a sentence) and copy or share that part.

Workspaces

- With two or more workspaces, press and hold one in the Workspaces list and choose Reorder workspaces. Drag by the handle, then tap Done. The order stays after switching and reopening; a new workspace goes at the end.

Everywhere (Android)

- On Home, Chats, Spaces, More and Search, scroll to the bottom: nothing hides under the tab bar anymore. On Home, check the last row and Diagnostics can be tapped and open what they say, not the Search tab.
- In a Space, remove a page's cover: "Cover removed" shows above the tab bar, and Undo brings the cover back.

Language

- Nothing should change in English. This build reads its words from translation files, so look for any blank or odd text: on the sign-in screens, in Settings, on the Spaces tab and inside a Space, on the tab names and in the workspaces side menu. In Settings, the cache size now reads like "348.2 kB".
- In your phone's Settings, Socio now has a language choice (the app stays in English until translations arrive): pick one, come back and check nothing breaks or goes blank.

Datasets (on a workspace that has dataset views turned on)

- Open a dataset in a Space, then one of its views: the first rows show at once, and scrolling down loads the rest, a page at a time, until the count under the table says all of them. Turn on airplane mode and open the view again: it shows what you last saw, every page of it, with a line saying when it was saved. Back online, pull down to refresh it.
- Change a view (hide a field in Filter and sort), then Save for everyone after someone else saved the same view on the web: Socio shows both versions, and Keep mine, Take theirs or Save as a new view settles it.
- Board, calendar, gallery and list views say "Opens on the web" in the list. Opening one says "Open this view on the web", with a button that opens the dataset in your browser. Table views open in the app as before.
- The line under a table says how many rows there are in all, for example "100 of 240 rows".
- Edit a cell that someone changed on the web after you opened it: Socio says someone else changed this cell, with Take theirs or Keep mine.
- A person who was removed from the workspace shows as "Unknown person".

## 0.2.10 (build 4033, 2026-11-28)

Your two notes on 0.2.9: remove a workspace from this phone, and workspace logos that follow the web; plus reply reports and a full-screen Update Socio.

**What to test**

Your notes

- Open the Workspaces list and press and hold a workspace: a menu shows Remove from this device (and Settings on the one that's open). It asks first, then signs you out of that workspace on this phone and deletes its copy here. Removing the open one switches to another workspace, or to Add a workspace if it was the last.
- The same Remove from this device is at the bottom of Settings, under On this device.
- A workspace that changes its logo on the web now shows the new logo in the Workspaces list and on Home the next time you open it, without adding it again. Setting it back to Socio's logo shows the default again.

Chats

- Give a socio's reply a thumbs-down to report it to Ingenio, with a reason and an optional note, when your workspace shares AI reply reports.

Update Socio

- The Update Socio screen now covers the whole screen on iPhone, down to the bottom edge.

## 0.2.9 (build 3974, 2026-11-27)

Your notes on 0.2.7: a QR scanner inside the app, a clearer Add a device screen, and quote-reply; plus folders in Spaces, and Google and Apple sign-in.

**What to test**

Your notes

- Add a workspace: tap Scan a QR code, allow the camera, and point it at the QR code from Socio on a computer (Get the app or Add a device). It opens the workspace to confirm. Try the torch in dim light. Any other QR code says it isn't a Socio code.
- Add a device: scan the code from Socio on a computer. The code you type on the computer is large at the top, with a countdown; Cancel is the only way out.
- Sign-in codes go through by themselves once you type or paste the last character. A wrong code clears the field and says how many tries are left.
- Long-press a socio's answer, or someone's message in a room, and choose Reply. A "Replying to" bar shows above the message box; your message goes out with a quote of theirs.

Folders in Spaces

- In a Space, ⋯ on a page, then Turn into folder: its text is hidden and its pages show inside. Turn into page brings the text back.
- New folder, then a page inside it. Open a folder to see what's in it.

Google and Apple sign-in (once your workspace's server is updated)

- Settings › Account › Sign-in methods: link your Google account, and your Apple ID on iPhone.
- Sign out, then sign in again with Continue with Google or Continue with Apple.
- Unlink one: it asks first.

## 0.2.8 (build 3887, 2026-11-27)

Media in the app, files that open in the app instead of the browser, and a clear Update Socio screen when a workspace needs a newer app.

**What to test**

Links

- After this update, scan the QR code from Socio on a computer with the Camera app: it opens Socio instead of the browser.

Media

- More → Media: browse your folders, switch between grid and list, filter by kind, and search.
- Open a picture, a PDF and a text file: the picture opens in the viewer, the PDF in Quick Look, and the text shows on its page. Share and Save work on each.
- In a chat or a room, tap a file under a message: it opens its page in Media, not the browser. That includes a file someone else sent in a room.

Updates

- If a workspace's server needs a newer app, that workspace shows Update Socio with a TestFlight button, and your other workspaces keep working. Nothing you wrote is lost: it sends once you update.

## 0.2.7 (build 3806, 2026-11-26)

Your three notes on 0.2.6, editing in datasets, and a newer foundation under the app.

**What to test**

Your notes

- Pictures on an issue: open one, then pinch or double-tap to zoom in, drag to move around while zoomed, and double-tap again to fit. With several pictures, swipe sideways to go to the next one.
- In the same viewer, drag a picture down to close it: the issue shows behind it. A short drag springs back.
- Search for something that matches nothing: a "No results" message shows in the middle of the screen with a Clear search button. A Space's page search, the Board and Schedules do the same, with Clear filters when filters are on.

Datasets (where the workspace has them switched on)

- In a table view, tap a cell to edit it. Dates use the phone's date picker.
- Add a row, change a field, and export a view as CSV through the share sheet.
- Change a view's layout or filters and save it for everyone while someone else saves the same view: the app shows their version beside yours, with Keep mine, Take theirs or Save mine as a new view.
- Edit a cell someone else just changed: the app shows their value and lets you choose.

Chats and rooms

- Send photos and files in a chat and in a room, then reopen them: they still show, along with older ones.
- Message times, who wrote each room message, and the details of a failed turn still show.

## 0.2.6 (build 3711, 2026-11-22)

Your two notes on 0.2.5, and the first part of datasets in Spaces.

**What to test**

Your notes

- Settings: at the bottom, under the app's version, a line shows the server's version, such as "Server: Socio v0.51.0 (3f08741)". Tap the footer to copy all three lines.
- In a chat, expand "Working · N steps" while a socio works: the steps sit closer together. Finished turns keep their spacing, because each step there is a button.

Datasets in Spaces (where the workspace has them switched on)

- Datasets show in a Space's tree next to its pages, and datasets in no Space are in a Private group at the top of Spaces.
- Space editors can move a dataset.
- Opening a dataset lists its tables and views. Views open once the server serves them.

## 0.2.5 (build 3687, 2026-11-22)

Ask a socio about a page, more room in chats, and less noise.

**What to test**

Page conversation

- Open a page in Spaces and tap the speech bubble in its top bar ("Ask about this page"). With several socios, pick one from the menu.
- Ask it something about the page, or to change it (for example, make a subpage for each linked tool). The chat shows "Working on <page>"; tap it to go back to the page.
- Back on the page, the socio's changes and new subpages show.

Chats and rooms

- Opening a chat, a room or New chat hides the tab bar. Back returns to the list with the bar.
- In a room, the line under the message box is gone.
- While a socio works, only one "Thinking" or "Working" shows: the chat's own line, or the pill when that line is out of view. "Jump to latest" no longer sits on top of it.

Approvals (with Socio v0.51.0 on the server)

- When a socio needs your OK, for example to import linked pages, it shows the approval card in the chat instead of asking you to type.

## 0.2.4 (build 3648, 2026-11-21)

Two of your notes on 0.2.3: rooms you can make in the app, and Board columns you can swipe.

**What to test**

New room

- In Chats, tap the compose button: it's now a menu with New chat and New room.
- New room: give it a name, add socios and people (several of each), then Create. The room opens in Chats. The first socio leads; other socios wait for an admin's approval, as on the web. People get an invite.
- Home's Rooms › New room opens the same form instead of the browser.
- Offline, the form says it needs a connection and sends nothing.

Board

- On the Issues Board, swipe left and right on the cards to move between columns. The chips follow, and up-and-down scrolling still works.
- On the Board, Back works by swiping from the left edge.

Fixed

- Android: creating a Space no longer crashes the app.

## 0.2.3 (build 3604, 2026-11-21)

Your note on 0.2.2, plus native motion.

**What to test**

Your note

- Start a new chat and type with the keyboard up: the message box sits right on the keyboard, whole, with its + and Send. There's no blank band above the keyboard.
- Type three or four lines: the box grows with the text instead of scrolling inside one line.

Motion

- Swipe the workspace drawer open and closed: it follows your finger and settles with a spring at your swipe's speed.
- Turn on Settings › Accessibility › Motion › Reduce Motion: the drawer and other animations jump straight to their end.

Better since 0.2.2

- After opening and closing Search, Home, Spaces and More come back at their top. A Space's page can still come back scrolled down (CB-462).

## 0.2.2 (build 3584, 2026-11-20)

Tabs that keep their place, a Spaces tab, and your two notes on 0.2.1.

**What to test**

Tabs

- The tab bar is Home, Chats, Spaces, More, plus Search.
- Open a chat, a page or an issue: the tab bar stays visible.
- Switch tabs and come back: each tab is where you left it.
- Tap the tab you're on: it goes back to its top.
- Search opens with the iPhone's own search field.

Spaces

- Pages changed elsewhere while your edits waited show at the top of the Spaces list. The Spaces tab's badge counts them, and the Chats badge no longer does.
- Edit a page, then go back: the Spaces list should be at its top, not scrolled under the bar.

Your notes

- "Jump to latest" floats over your messages as clear glass, with the text showing through. While a reply runs, the "Working" pill floats beside it.

Known issue: on iPhone, opening Search from Spaces and closing it can leave the Spaces list scrolled down. Tapping the Spaces tab fixes it (CB-462).

## 0.2.1 (build 3572, 2026-11-20)

Your TestFlight feedback from 0.2.0, plus SF Symbols, iPhone buttons and system colors.

**What to test**

Your feedback

- In Chats, swipe a row open, then scroll up and down: scrolling should keep working, and the open row should close. Only one row opens at a time.
- The Archive and Delete circles and their labels should fit inside the row.
- The Inbox tab is gone. Approvals, changed pages, invites and unread rooms show at the top of Chats, and the Chats tab shows a badge with their count.
- In a new chat, the space above the first message should match the space on the sides.
- "Jump to latest" and the "Working" pill shown during a reply are now Liquid Glass.

Icons, buttons and colors

- Icons everywhere are the iPhone's own (SF Symbols).
- Buttons are iPhone capsules in Socio's teal.
- Backgrounds, text and separators use the iPhone's own colors. In light mode, gray secondary text is Apple's standard gray, a little lighter than before: say if it reads too faint.
- Turn on Settings › Accessibility › Display & Text Size › Increase Contrast: colors should get stronger everywhere.

## 0.2.0 (build 3553, 2026-11-20)

Bigger iPhone text, Apple-style lists, swipe actions and pull to refresh. New since build 3520 first.

**What to test**

Text

- Text everywhere is the iPhone's own sizes: chat messages and list rows are larger, and big page titles are bold. Turn up the text size in iPhone Settings › Display & Brightness › Text Size and check a few screens still read well.

Lists

- Chats is a plain list like Messages. Settings looks like the iPhone's Settings app, in grouped boxes.
- A socio's page, Spaces, the Inbox and an issue's fields are grouped boxes too.
- Pull down on Chats, Inbox, the Board, Spaces, a Space, Memories, Approvals or Activity to refresh it.

Swipe actions

- In Chats, swipe a chat to the left: Archive (a full swipe archives it, with Undo) and Delete (asks first).
- Swipe an unread room to mark it read.

Switches

- Settings' Light / Dark / System, the Board's board/list toggle, a Space's tabs and Schedules / Jobs use the iPhone's own segmented control. Runs' filter is a menu.

Chats

- Under a reply, open "Worked for … · N steps" in a long chat: the row should stay where you tapped it, with the steps opening below.

Issues

- File an issue has a "Plugins and apps" row: pick which plugins or apps it's about (needs the latest server). Admins can change them on the issue page; the Board's Filters has a Component filter, and cards show the tags.

Also in 0.2.0, if you haven't tried them in 3516 or 3520: the iPhone's own top bars, long-press and ⋯ menus, swipe-down sheets, the page editor's keyboard bar (please check it on a real iPhone), Home's socio rows and socio page, and the iPhone's own rename box.

## 0.1.0 (build 3520, 2026-11-19)

**What to test**

- Home: the top bar is one row with the workspace name, and the New chat button is gone. Tap a socio's row to open its page; the pencil next to it starts a chat.
- Module pages start with a small colored tile and a line about the page.
- Renaming a chat, Save as page and New page use the iPhone's own text box.

## 0.1.0 (build 3516, 2026-11-19)

**What to test**

- Every page uses the iPhone's own top bar: big titles on lists that shrink as you scroll, and the system Back.
- Long-press menus and ⋯ menus are the iPhone's own. Pickers open as sheets you can swipe down.
- The page editor: its top bar, a title that scrolls with the page, and the formatting bar on top of the keyboard.
- Chats: links open inside the app, file chips show their size, your own messages show formatting.
- Swipe down to hide the keyboard; tap Search again to type.
- Also new: New Space, Attach on an issue, Select and a list view on the Board, the reply action row, and "Welcome back." on sign-in.
