---
title: 'Extensions'
description: 'Install features on this instance and choose who can use them.'
---

**Extensions** in the sidebar is for admins. It lists what this instance offers and what is installed. Nothing is installed until an admin installs it, and uninstalling keeps the extension's data for a later install.

Whoever operates the server decides what this instance offers: an extension that ships with Socio is offered only when they list it. If **Extensions** offers nothing, or not the extension you want, ask them. When they stop offering an extension that is already installed, it stays installed and keeps working, and its card under **Installed** says "no longer in the catalog". You can still disable or uninstall it there; uninstalling keeps its data, but it can't be installed again until it is offered again.

## Catalogs

The **Catalogs** tab lists where this instance's extensions come from, in order. When two catalogs list the same extension, the one higher in the list is offered. Catalogs marked **Can't be removed here** come from the server's settings: you can't remove or move them from this page.

Each catalog shows whether it is working, how many extensions it lists and when it was last fetched. A catalog that can't be fetched keeps offering its **last good copy**, and says since when; one with no good copy offers nothing and says why. When some of its entries need attention, open that line to see the extensions that were skipped or that an earlier catalog already offers. **Refresh all** fetches every catalog again now; they are also fetched every 15 minutes.

To add a catalog, paste its address. If it needs a token, check **Needs a token** and paste it: it is saved in **Settings → Secrets** under the name shown, with the catalog, and never shown again. If a secret already has that name, choose another name. You can add catalogs only from the addresses whoever operates the server allows with the `PLUGIN_CATALOG_SOURCES` setting. Until they set it, the tab says adding catalogs isn't enabled, and an address outside it is refused as not allowed for catalogs on this instance. Removing a catalog stops offering its extensions; ones already installed stay installed. Use the arrows to change the order of the catalogs you added. When more than one catalog offers extensions, each card in **Discover** shows where it comes from.

## Two kinds of extension

- **Runs inside Socio.** Code that ships with Socio. Installing it is the whole setup: there is nothing to deploy, and it has no replicas to scale.
- **Runs as its own service.** A separate service on the workspace app runtime, opened on its own address. It needs the app runtime set up by whoever operates the server, and its card shows whether it is running and how many replicas it has.

## Choose who can use it

Each installed extension has **Who can use it**: **Admins only** or **Everyone (members too)**. It decides who sees the extension in the sidebar, who can open it, and whose connected agents and socios get its tools. Narrowing it to admins takes the extension away from members at their next request, including tools a socio already had in a running chat. Installing, settings, the audience itself and uninstalling stay with admins.

## Settings

An extension's settings are on its installed card. Saving applies them at once. For an extension that runs as a service, saving restarts it with the new values.

## The calendar extension was removed

The calendar that used to ship with Socio is gone. For a team calendar, keep the events in a dataset and add a calendar view to it. If the calendar is still installed here, its card under **Installed** has nothing to open any more: uninstall it. Uninstalling keeps its data.
