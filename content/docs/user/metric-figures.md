---
title: "Reading a metric's figures"
description: 'See how a figure was worked out, and what Partial, Not recorded and an empty figure mean.'
---

A figure on a dashboard that comes from a [metric](/docs/metrics) can tell you how it was worked out: what it counts, for which days and from which rows.

## See how it's worked out

On the web, choose the button for **How it's worked out** beside a figure or at the end of a table's row. On a chart, click a bar or a point. With the keyboard, use the arrow keys to choose a column, then press Enter.

A panel opens with the figure and its dates, what it means, who defined it, what was left out and which version the dashboard uses. Below are three tabs:

- **Rows** lists the rows behind the figure and says what they add up to. If there are too many to list, choose a shorter period.
- **Definition** is the metric's full definition.
- **Query** is what Socio asked the data, step by step. It's meant for someone who wants to check the work.

The panel works the figure out again when you open it. If the data changed since the dashboard loaded, it says "This is now" and the new figure. Choose **Refresh** on the dashboard to bring the rest up to date.

In Socio Mobile, tap the figure. You see the same explanation without the rows and the query.

If a block has a small **i** instead, choose it to read what its figures mean and who defined them.

If you can't read the data behind a figure, neither the figure nor its formula is shown. The panel names who defined the metric, so you know whom to ask about access.

## Partial periods

A month that isn't over yet has fewer days than the month before, so its bar is shorter for that reason alone. Such a period is marked **Partial**, and a note says how much of it counts: "* May 2026 is partial (12 of 31 days)".

A figure for the last 90 days, or any other dates that always end today, isn't marked: no more days are to come.

A period is also partial when the dashboard's dates start or end in the middle of it. If you look at January 15 to March 31 by month, January has only 17 of its 31 days.

In a tooltip or a table, a week goes by its first and last day, such as "Dec 7 – 13, 2026". If it isn't whole, the mark says how many of its days count: "Partial, 4 of 7 days".

Compare a partial period with the same days of an earlier one, not with a whole one.

Figures that say how much there is at one time, such as open orders, aren't marked. They don't add up over days, so an unfinished month doesn't make them smaller.

## Figures recorded each night

Some metrics say how much there is at one time, such as open orders or stock. The data tells only how much there is now, so Socio records these figures once a night, in the last hour of the workspace's day.

A dashboard shows how much there is now, whatever dates it's set to, and says **Now** under the figure. If its dates don't include today, it says **Now, not for the dates above**. It can't show past values yet. For those, ask a socio, or an agent you connected:

> How many open orders did we have at the end of each month this year?

What to know about past values:

- **Records start when the metric is published.** Earlier dates have no figure. They can't be filled in later. An older version, or an archived metric, is recorded only while a published dashboard or ratio uses it.
- **A past period is as of its last day.** For May, that is the figure recorded on May 31. If that night is missing, the last one recorded among the period's final seven days is used, and the answer names the day. With none of those, the period has no figure.
- **Splits are recorded too,** for up to five fields that have a list of choices, one field at a time. There are no past values for other selections of rows.
- **The rows aren't kept,** so nobody can list the rows behind a past value.

**Not recorded** means that there is no record for that time. It doesn't mean zero.

If the records stop, the dashboard says since when and why, for example because the metric's owner left or can't read the data any more. Socio records with the owner's access and nobody else's.

## When there is no figure

An empty figure isn't zero either. The panel says why it's empty:

| It says                       | What it means                                                           |
| ----------------------------- | ----------------------------------------------------------------------- |
| No rows count in this period  | Nothing in these dates fits the definition                              |
| Its rows have no amounts      | There are rows, but the column that is added up is empty in all of them |
| There is nothing to divide by | A ratio's lower number is zero or missing                               |
| There was too much to read    | Choose a shorter period                                                 |

When only some rows have no amount, the figure is shown without them. The panel says how many there are, or, if it couldn't count them, that some rows may have no amount.

## When two figures don't match

Before you decide that one of them is wrong, open **How it's worked out** for both and compare:

1. **The dates.** A block can keep its own dates instead of the dashboard's.
2. **The version.** Two dashboards can use different versions of one metric.
3. **The kind of money.** Booked and collected amounts differ even when both are right.
4. **What was left out.**
5. **The time.** One of the dashboards may have loaded before the data changed.

If the definition itself is wrong, tell the person named under **Defined by**. Only a metric's owner can publish a new version of it.
