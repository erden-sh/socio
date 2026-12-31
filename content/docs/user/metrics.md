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

A metric is published together with a dashboard that uses it. Open your draft dashboard on the web and choose **Publish**. **Review and publish** then shows:

- **Metrics that go live with it,** each with its figure, its unit and how it's worked out
- **Who will see it**
- **Checks** and anything **To fix first**

If something changes while you are looking, nothing is published. The page shows how it is now, with the changes marked.

From then on, everyone who can read the metric's data can use it, on other dashboards too. That stays so if you return the dashboard to draft. People who see the dashboard can read what the metric means, but they see its figures only if they can read its data.

## When a definition changes

A published definition isn't edited. A change makes a new **version**, which only the metric's owner can publish. Ask a socio or your agent for the change, then publish it with a draft dashboard, as you would a new metric. Taking a newer version into a ratio needs neither: its owner does that on its own page, as described below.

Dashboards stay on the version they use, so no figure changes without someone deciding it. If you can edit such a dashboard, a line at the top says that the metric has a newer definition. Choose **Compare** there to see:

- both versions' figures side by side, with the **Difference**
- what changed, such as "It now also leaves out Test orders."

Then decide for each metric:

- **Move to version 3** uses the new one. Nothing changes until you choose **Update dashboard**, or **Update for everyone** if the dashboard is published.
- **Keep version 2** stays with the old one. You aren't told again until there is a version after that.

A ratio, such as refund rate, divides one metric by another and keeps the versions it was published with. When one of those has a newer version, the ratio's owner sees a line on dashboards that use the ratio, where its figure is explained and in the list of metrics: "Refund rate uses Sales, which has a newer definition." Choose **Compare** there to see the ratio's figures as it is and with the newer version. Tick **Use version 2**, then choose **Publish version 3 of Refund rate**. Dashboards keep the version they use until someone updates them. **Keep version 1** leaves the ratio as it is, and you aren't told again until there is a version after that.

For everyone who can edit a dashboard, its **Compare** page also says which version a ratio still uses.

## On your phone

Socio Mobile shows dashboards with metrics and explains their figures. Adding blocks, comparing versions and publishing a new metric are done on the web.
