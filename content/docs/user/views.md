---
title: 'Views of a table'
description: 'Show a dataset table as a table, list, board, calendar or gallery, filter and sort it, edit cells in place, and export it.'
---

A **view** is a saved way of looking at one table of a dataset: which rows to show, in what order, which fields, and in which layout. Open a dataset, choose a table, and pick a view from the switcher above the rows. Every table has the built-in view **All rows**.

Views change how you see the data, never what you may read. Your own access to the dataset decides which rows appear. A shared view does not give anyone access to the dataset.

Views come with the **Dataset views** feature, which is on unless an admin has turned it off. If you don't see the switcher, ask an admin.

## Layouts

Choose the layout under **Layout** in the view's toolbar.

| Layout       | Shows                                                      | Needs                                |
| ------------ | ---------------------------------------------------------- | ------------------------------------ |
| **Table**    | One row per line, one column per field, with column totals | nothing                              |
| **List**     | One line per row, headed by a title field                  | a title field (a default is chosen)  |
| **Board**    | Cards in columns, one column per value                     | a select, person or checkbox field   |
| **Calendar** | Rows on the days of a date field, with an optional end     | a date or date and time field        |
| **Gallery**  | Cards with a cover image                                   | an optional file field for the cover |

- A table can show a total under any column: count, filled, empty, sum, average, minimum or maximum. The number kinds take sum, average, minimum and maximum. Totals count every matching row, not only the rows loaded so far.
- On a board, **Columns by** names the field. Cards sit in the column for their value, and a column called **No** followed by the field's name (for example **No status**) holds rows with none. Use **Move to** on a card to change its value; the move is a cell edit, and it needs the same permission (see [Edit in place](#edit-in-place)). A board can sum one number field per column.
- A calendar has a range: **Month**, **Week**, **Day** or **Agenda**. The view saves which one it opens in, but today's clients show fewer. On the web the calendar offers **Month** and **Week**; a saved **Day** opens as Week and a saved **Agenda** as Month. On a phone it opens as **Day**, except that a saved **Agenda** opens as Agenda. A row with an end date shows on every day it spans.
- Long tables load a page at a time. Choose **Load more** for the next page. A **List** or **Gallery** that is ordered by a date opens at today, with **Show earlier rows** above it; a **Table** always starts at the top.
- A view saved by a newer version of Socio may use a layout this version doesn't know. It then shows as a table, with a note.

## Filter, sort and group

The toolbar has **Filter**, **Sort**, **Group**, **Fields** and **Layout**.

**Filter.** Add conditions and choose whether rows must match **all conditions** or **any condition**. The operators follow the field's type: text has _contains_, _starts with_ and _is empty_; numbers have _=_, _<_, _is between_ and so on; dates have _is before_, _is on or after_, _is between_ and _is within the_; selects and people have _is any of_ and _is none of_; fields that hold several values have _has any of_ and _has all of_. For a person field, **Me** means whoever is looking, so a shared view of "assigned to me" shows each person their own rows. A date condition can also be relative: **Past** or **Next**, a number and a unit (days, weeks, months, quarters or years), counted with today included.

A filter that holds groups of conditions, or a calendar period the editor can't show, still applies as saved. The toolbar says it is edited elsewhere.

**Sort.** Up to five sorts, each ascending or descending. Without one, rows come in key order.

**Group.** Group rows by up to two fields. For a date field, group **By period** (day, week, month, quarter or year); otherwise group by the **Exact value**. Each group shows its row count.

**Fields.** Choose which fields show, their order, their width and whether long text wraps. **Show first on small screens** ranks the fields a phone should show before the rest.

## Shared views and personal views

A view is either **shared**, so everyone who can read the dataset sees it, or **personal**, so only you do. Personal views are listed under **Yours** and marked **(only you)**.

Anyone who can read a dataset can make personal views of it. Saving a view for everyone is limited to the people who manage the dataset: its owner, and admins for workspace datasets.

## Changes are your draft first

When you change the filter, sort, grouping, fields or layout of a view, nothing is saved for anyone. The change becomes **your draft** of that view, marked **Changed for you**. It stays with your account, so it is there on your other devices. Other people keep seeing the view as it was saved.

A bar then offers what you can do with the draft:

- **Save for everyone** replaces a shared view with your draft. Only people who manage the dataset see this button.
- **Save** keeps a change to your own personal view.
- **Save as new view** makes a new view from the draft. Give it a name, and choose whether everyone who can read the dataset sees it. The choice is offered only if you may share views. The built-in **All rows** view is never overwritten; save your change as a new view.
- **Reset** throws the draft away and returns to the view as saved.

If someone saved the shared view while you were working, **Save for everyone** doesn't overwrite theirs. A dialog, **Someone saved this view**, lists what differs and offers **Keep mine**, **Take theirs** or **Save mine as a new view**. Nothing is merged.

If a field a view uses is later removed or retyped, the view still opens. The parts that no longer fit are skipped, and a note lists them.

Agents you have connected, and socios, can also make views for you. A personal view they make appears under **Yours**, marked **Agent** or **Socio** on its tab, with a note above the rows saying it was made by a connected agent or a socio. A change they make to a shared view reaches you as your draft, never as a saved change. See [Connected agents](/docs/connected-agents).

## Edit in place

If you may write to the dataset, you can edit a cell in the table, a card, or the row's detail. Choose **Edit** on a field (or **Edit** beside it in the detail, which lists every field of the row). Each field type has its own editor: a date picker, a list of options, a person search, a file upload. A value that doesn't fit the field (a letter in a number, an empty required field) is refused with a note beside the cell.

- **Two people edit at once.** An edit is a change from the value you saw. If the cell has changed since, **Someone changed this cell** shows both values and you choose **Keep mine** or **Keep theirs**.
- **A failed save** keeps your value and offers **Try again**.
- **New row** adds a row, with fields left empty taking their defaults. A key left empty is numbered automatically where the table does that. If the connection drops while a row is being added, **Try again** sends the same values and never adds the row twice.

Some tables can't be edited in a view, and say why: a table that has no primary key; a dataset written by an extension (only that extension changes its rows); an analytical table.

Edits go through the dataset's own history, so the row's history and the audit show who changed what.

## Export to CSV

**Export CSV** downloads the rows of the view as you see it, with your draft's filter and sort. An export takes at most 100,000 rows. A view with more says how many it has and asks you to narrow the filter first. Each export is recorded in the dataset's audit.

A value a spreadsheet would run as a formula (one that starts with `=`, `+`, `-`, `@`, a tab or a carriage return) begins with an apostrophe, so it opens as text. See [Data and media](/docs/data-media) for binary columns.

## Limits

- **Analytical tables** aren't supported by views yet. A table kept for analytics (the DuckDB kind) has no views, and its rows can't be edited in a view. A [dashboard](/docs/dashboards) can read it.
- A view over a dataset an extension writes is read-only.
