---
title: 'Metrics'
description: 'Define a number once, such as net sales, and use it on any dashboard with the same meaning.'
---

A **metric** is a number your team defines once, such as net sales or open orders. The definition says what the number counts, what it leaves out and which date it goes by. Every dashboard that uses the metric follows that definition, so two people who look at net sales for the same dates look at the same number.

To see how a figure on a dashboard came about, read [Reading a metric's figures](/docs/metric-figures).

## Put a metric on a dashboard

Open a dashboard you can edit and choose **Add a block**.

1. Find the metric. The list shows each one's name, its meaning and its figure for the dashboard's dates. Only metrics whose data you can read are listed.
2. Under **Show it as**, choose **One figure**, **Over time** or a split, such as **Split by Region**. A metric can be split only by the fields its definition names.
3. Look at the preview, then choose **Add to dashboard**.

On a dashboard that is already published the button says **Add and publish**, because everyone who can open the dashboard sees the new block right away.

To start a new dashboard this way, open the menu beside **New dashboard** and choose **Start from a metric**. It is made as a draft that only you see.

If a metric can't be added, the list says why. It may still be a draft, or its unit may have changed and its owner has to confirm the new one.

## Define a new metric

Ask a socio, or an agent you connected. Say what the number means in your own words:

> Help me define a metric: net sales. Payments received minus refunds, on the day the money moved. Leave out test orders.

It looks for a metric that already fits, tries the definition on your data and shows you the figure. Before you accept it, check:

- **What it counts and leaves out.** Ask how many rows are left out, and why.
- **The date.** An order can be counted on the day it was placed, shipped or paid.
- **The unit.** If nobody has said what a column holds, such as US dollars or cents, you are asked.
- **The kind of money,** for an amount of money. The choices are in the table below.

| Kind          | Example                                                    |
| ------------- | ---------------------------------------------------------- |
| **Pipeline**  | Deals that may still be won                                |
| **Booked**    | Orders or contracts agreed                                 |
| **Billed**    | Invoices sent                                              |
| **Collected** | Payments received                                          |
| **Run rate**  | Recurring income as it is now, as a monthly or yearly rate |

The kind is shown with the figure, so booked and collected money aren't taken for each other.

A new metric is a **draft** that only you can use. An agent can write a draft for you, but it can't publish one.

## Publish a metric

Publish a metric on the metric's own page, or together with a dashboard that uses it. Both are done on the web.

**On the metric's own page,** you see the draft's figure and **How it's worked out**. Choose **Publish…**. To find the page, see [See all metrics](#see-all-metrics).

**Together with a dashboard,** open your draft dashboard and choose **Publish**. **Review and publish** then shows:

- **Metrics that go live with it,** each with what it means and its figure for the last 90 days, or how much there is now. If some rows have no amount, it says how many. **How it's worked out** explains the figure.
- **Who will see it.** If the dashboard isn't in a Space yet, only you will. To change that, choose **Share to a Space…** right there. People in the Space see the dashboard only once you publish it. Workspace admins see every Space, also those they aren't in.
- **Checks** and anything **To fix first**

If something changes while you are looking, nothing is published. The page shows how it is now, with the changes marked.

A metric that says how much there is at one time, such as open orders, is recorded every night from the day you publish it. A dashboard shows how much there is now; for past values, see [Figures recorded each night](/docs/metric-figures#figures-recorded-each-night).

Once a metric is published, everyone who can read its data can use it, on other dashboards too. That stays so if you return the dashboard to draft. People who see the dashboard see the metric's figures, and what they mean, only if they can read its data.

## When a definition changes

A published definition isn't edited. A change makes a new **version**, which only the metric's owner can publish. Ask a socio or your agent for the change. The new version is a draft until you publish it on the metric's own page, or with a draft dashboard, as you would a new metric. Taking a newer version into a ratio needs neither: its owner does that on a page of its own, as described below.

On the metric's page, its owner sees the draft beside the published version: both figures, and what changed. **Publish…** makes it the current version, and **Discard…** throws it away. There is no **Publish…** if you can't read the data behind the published version. The page can't show you then what would change, so publish the draft with a dashboard.

Dashboards stay on the version they use, so no figure changes without someone deciding it. If you can edit such a dashboard, a line at the top says that the metric has a newer definition. Choose **Compare** there to see:

- both versions' figures side by side, with the **Difference**
- what changed, such as "It now also leaves out Test orders."

Then decide for each metric:

- **Move to version 3** uses the new one. Nothing changes until you choose **Update dashboard**, or **Update for everyone** if the dashboard is published.
- **Keep version 2** stays with the old one. You aren't told again until there is a version after that.

A ratio, such as refund rate, divides one metric by another and keeps the versions it was published with. When one of those has a newer version, the ratio's owner sees a line on the ratio's own page, on dashboards that use it and where its figure is explained: "Refund rate uses Sales, which has a newer definition." Choose **Compare** there to see the ratio's figures as it is and with the newer version. Tick **Use version 2**, then choose **Publish version 3 of Refund rate**. Dashboards keep the version they use until someone updates them. **Keep version 1** leaves the ratio as it is, and you aren't told again until there is a version after that.

For everyone who can edit a dashboard, its **Compare** page also says which version a ratio still uses.

## See all metrics

On the web, open **Dashboards** and choose **Metrics**. The list shows every metric whose data you can read, with its figure for the last 90 days. For a metric that says how much there is at one time, such as open orders, it shows how much there is now.

Choose a metric to open its page: its figure, what it means, who owns it, which version is published and which dashboards use it. **How it's worked out** shows what the figure counts and leaves out, the rows behind it and its query.

Once you can read two published versions of a metric, its page lists them under **Versions**, with the day each came out and who published it. The newest one says what changed since the version before. For an older one, choose **What changed**.

## Archive a metric you no longer need

The metric's owner opens its page and chooses **Archive…**. From then on:

- Nobody can add it to a dashboard or a ratio.
- Dashboards that use it still show it.
- If its figure is recorded each night, that goes on only while a published dashboard or ratio uses it. Nights without a record stay empty.

Archived metrics are in the list under **Archived**. To bring one back, its owner opens it and chooses **Restore**. If another metric counts the same by then, it can't be restored. The page names the other one if you have access to it.

## When a metric's data was deleted

Once the data behind all versions of a metric is deleted, it has no figure any more. Its owner finds it in the list under **Data deleted**. If it was ever published, workspace admins do too. To delete the metric for good, open it and choose **Remove…**. If it was published, archive it first. You can't undo this, and dashboards that still use the metric say that it is gone.

## When a metric's owner has left

Only its owner can change, publish or archive a metric. If the owner has left, or can't read its data any more, a workspace admin who can read that data sees **Take over** on the metric's page. The metric is then theirs, with any draft the former owner left. Its figures and dashboards stay as they are.

## On your phone

Socio Mobile shows dashboards with metrics and explains their figures. Adding blocks, comparing versions, publishing a new metric and archiving one are done on the web.
