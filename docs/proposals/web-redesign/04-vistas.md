# PRD 4 · Adoption across all web views

Proposal for review · [Program](../WEB-REDESIGN.md) · [Plan](plans/04-vistas.md)

## Outcome

Any module feels like part of Socio when navigating, searching, editing, reviewing or acting. Each family keeps the specialized interactions it needs. The scope is checked against the routes and the catalog's surfaces that have no route of their own.

## Family and exit criteria

| ID    | Family                     | Scope and criteria                                                                                                                                                                                                       |
| ----- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| VI-01 | Entry and support          | Home, authentication, onboarding, recovery, consents, device verification, help, releases, Docs and error. Must work from a direct link, with and without a session.                                                     |
| VI-02 | Conversation and execution | Chat, socio profiles, rooms, Ask, voice, computers, coding, Runs, Approvals and Activity. Keep the composer, drafts, streaming, scroll following, shortcuts and live state handling.                                     |
| VI-03 | Content and data           | Spaces and their sections, Pages, editor, Datasets, Media, Learning and Memories. Keep the tree, links, search, editing, saving, preview and authorization.                                                              |
| VI-04 | Work management            | Issues, Schedules, Apps, Plugins, Calendar and Planner. Keep the board, detail, editing, calendar and integration loading. Externally hosted plugins follow the iframe contract.                                         |
| VI-05 | Administration             | Remaining Settings, Socios, Connected agents, Platform and Operations. Keep settings, authorization, metrics, filters, logs and confirmations for high-impact changes.                                                   |
| VI-06 | Cross-cutting close-out    | Every route, panel or critical state has a family and evidence. Inherited CSS rules are retired after checking their last use. Exceptions for the editor, charts and plugins are documented with an owner for follow-up. |

## What each family decides

The family selects its samples, pattern and states from the catalog. For new views that are requested, three HTML alternatives are reviewed before integrating their structure. The next family can start when the previous one has its pass recorded and the shared pieces are stable. There can be Quick actions in a collection with frequent actions, or Access review when a real state is available and its action has permissions.

By default each change is verified on desktop and 390 px, Erden Glass and Socio, light and dark. The gallery validates the seven palettes. Sensitive states add tests for roles, direct links, error, loading, keyboard and reduced motion. The decision is documented when a screen needs specialized CSS or when an iframe depends on its own theme.

## Program acceptance

The review records the URL or entry point, role, states, sizes, visual comparison evidence and a functional test per family. The set covers the catalog verified against the router's current tree. The app release can evaluate the redesign deliverable by deliverable without changing the URLs, capabilities or permissions of the included views. [Router](../../../packages/client/src/routes.ts), [module routes](../../../packages/client/src/modules/routes.ts), [existing scenarios](../../../scripts/ui-smoke.mjs)
