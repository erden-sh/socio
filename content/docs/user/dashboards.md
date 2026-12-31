---
title: 'Dashboards'
description: 'Read tiles, charts, tables and checks over your datasets, change what they show, and share them in a Space.'
---

A **dashboard** is a page of figures drawn from your datasets: tiles with the key numbers, bar and line charts, tables you can open row by row, and checks that say whether the data can be trusted. Open **Dashboards** in the sidebar to see the ones you can read.

Dashboards come with the **Dashboards** feature, which is on unless an admin has turned it off. If the item is missing from the sidebar, ask an admin.

## What a dashboard holds

| Block                            | Shows                                                                                                          |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **Tiles**                        | A few figures, each with an optional comparison (for example against the previous year) and a small trend line |
| **Bar chart**                    | Figures by month, region or another grouping, optionally stacked                                               |
| **Line chart**                   | A trend over time                                                                                              |
| **Table**                        | Rows of figures with totals; a row can open to show its detail                                                 |
| **Checks**                       | Each check as passed, failed or unable to run, with its figures, and any known gaps                            |
| **Status**                       | One line summarizing the checks, such as "All checks pass" or "2 checks failing"                               |
| **Text**, **Callout**, **Notes** | Written explanation. Text can include live figures. A callout can appear only when a check fails               |

Every figure is computed from the dataset when you open the dashboard, as you. **Refresh** reads the data again; otherwise recent answers may come from a short-lived cache.

A figure that includes rows not yet verified is marked **Unverified**, and a bucket that is still filling (this month, say) is marked **Partial**, so a half-finished month doesn't read as a drop.

A block that reads a dataset you can't read shows its title and says you can't read its data, and the rest of the dashboard still runs. Seeing a dashboard never gives you its data.

## Settings

A dashboard may offer **Dashboard settings**: a choice such as Cash or Accrual, a period such as Year to date or Trailing 12 months, or a range of dates. A period can also be **Custom** (a **From** and **To**, or **Last** a number of days, weeks, months, quarters or years).

A dashboard can also have a **date range** at the top: choose a common range, such as Last 30 days, or your own dates, and every block that follows it changes with it. The range is kept in the link; a block with dates of its own keeps them and says so. To add one to a dashboard, ask a socio or your agent: "Give this dashboard a date range."

A setting is remembered for you, on any device, unless the dashboard keeps it in the link instead. A setting kept in the link lets you send a colleague the dashboard as you see it. Everyone starts from the dashboard's defaults; your choice doesn't change what others see.

Times are read in the workspace's time zone unless the dashboard sets its own.

## Drafts and publishing

A new dashboard starts as a **draft**: "only you can see it until you publish it". Open it, check the figures, and choose **Publish**. If the draft was changed since you opened it, by an agent for example, nothing is published: the page shows the new version for you to check first. A published dashboard in a Space is visible to everyone who can read that Space.

A check compares two figures, counts rows, or works out what share of the data has a problem: "11.3% of 124 rows don't meet this. The limit is 2%." It can also say whether the data is up to date: "The newest row is from Dec 26, 2026. It must be from Dec 27, 2026 or later." A share with nothing to look at, or no date to go by, is shown as unable to run, not as passed.

A check can be set to block publishing. When you choose **Publish**, Socio runs those checks again on the current data, as you, with the dashboard's default settings. If one fails or can't run, the dashboard stays a draft and the page lists the checks to fix, with their figures. Nobody can skip them, admins included.

The same checks run when you save a change to a dashboard that is already published, because the change shows at once. If one fails, nothing is saved and the published version stays as it was. Fix the data, or change the check in the definition. Drafts always save.

To take back a dashboard you own, open the **⋯** menu on its page, on the web or in Socio Mobile. Both choices ask first, and say how many people lose access:

|                       | Return to draft                                          | Unshare       |
| --------------------- | -------------------------------------------------------- | ------------- |
| **Who sees it after** | Only you                                                 | Only you      |
| **Where it is**       | Still in the Space                                       | Your own list |
| **Status**            | Draft: its blocking checks run when you publish it again | Unchanged     |

Its versions, its definition and the settings each person chose are kept. Once it is a draft again, agents and socios working for you can change it, as any draft of yours. You can share an unshared dashboard to a Space again.

To share a dashboard that is only yours, choose **Share to a Space…** in the same menu and pick a Space you edit. It moves there with its versions and everyone's settings. Before you confirm, Socio says how many people gain access and how many of them can't read all of its data. A draft stays a draft: nobody else sees it until you publish it. A published dashboard shows to the Space at once, so its blocking checks must pass first, as when you publish. To move a dashboard from one Space to another, unshare it, then share it.

Only the dashboard's owner sees these choices, and for a published one in a Space, only while they may edit that Space. The Space's other editors can still change or delete a published dashboard. Someone who opens a link to a dashboard they can no longer see reads that it isn't available: it may have been deleted, or it isn't shared with them. Socio Mobile removes its offline copy the next time that person opens it, or the list of dashboards, while online.

A personal dashboard, one that isn't in any Space, is only ever yours, published or not.

Dashboards made by an agent you connected are drafts too. An agent only makes drafts for you; it never publishes, never shares, and never changes a dashboard that is already published (it makes a draft copy instead). A draft an agent made for you shows in your list with the **Draft** label, and only you see it. Review the figures against the data, read the text it wrote, and publish only what you would sign. See [Connected agents](/docs/connected-agents).

## Make and change a dashboard

Choose **New dashboard** on the list (or **Ask a socio** when you have none yet), or **New dashboard** on a dataset's page. The **Ask a socio** panel opens beside the page with a request in its box, not sent: finish it, pick the socio if you have several, and send it. From a dataset's page the conversation is about that dataset. The socio builds the dashboard as a draft only you see, and the chat shows it as a card with **Open**. A socio reads only the datasets it was given. If it can't read the one you mean and the dataset is yours (or, for an admin, a plugin's), it asks you for access in the chat, and you approve or decline. For someone else's dataset, even one shared with you in a Space, the socio can't ask you: its owner gives the socio access on the **Data** page, or makes the dashboard. Review the draft, then publish it.

To write the dashboard yourself, choose **Advanced: write the definition** next to **New dashboard** on the list. The editor takes the definition as JSON. On a computer it suggests what fits as you type (**Ctrl+Space** asks for suggestions), explains a field when you point at it, and underlines what is wrong; on a phone or tablet it is a plain text box. Choose **Where**: **Personal**, or a Space you edit. **Check** lists every problem with its place in the definition, and compares each query with the live tables, as you. **Create** (or **Save**, when editing) saves it, and a save with problems is refused.

A definition has at most 40 blocks, 10 data sources, 10 settings and 40 checks, and is at most 256 KB. The format, with an example, is in [Data and dashboards for agents](/docs/data-for-agents); it is the same one an agent writes. To make a check block publishing, add `"onFail": "block"` to it.

If someone saved the dashboard while you were editing, the editor says so, with the version number, and offers **Load their version** or **Save mine over it**. Each save is kept as a version.

You edit a dashboard when you may edit it: your own, or one in a Space you edit. A draft is edited only by the person it is for.

## On your phone

Socio Mobile opens the dashboards you can see, with the same settings, and keeps the last run to show offline. You can also publish a draft, return a dashboard to draft, unshare it and share it to a Space, with the same rules as on the web. Each asks first, and needs a connection. Dashboards are made and changed on the web.
