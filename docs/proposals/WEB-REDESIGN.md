# Socio web redesign

Proposal for review · November 24, 2026

Socio needs a shared visual identity across the whole web app and a predictable way to change themes. The first visual deliverable is an HTML gallery that compares the seven palettes on the same components. People Desk is the first pilot inside the app. The end goal covers every family of views.

## Deliverables

| Deliverable              | PRD                                      | Development plan                                | Condition to move on                                                                                                                         |
| ------------------------ | ---------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Appearance and themes | [PRD 1](web-redesign/01-apariencia.md)   | [Plan 1](web-redesign/plans/01-apariencia.md)   | The initial gallery demonstrates light and dark, and the preferences pass inheritance, reload and session-change tests.                      |
| 2. Component foundation  | [PRD 2](web-redesign/02-componentes.md)  | [Plan 2](web-redesign/plans/02-componentes.md)  | The gallery covers the 25 primitive families and a sample of composite patterns, with keyboard, touch and seven-theme evidence.              |
| 3. Shell and People Desk | [PRD 3](web-redesign/03-shell-people.md) | [Plan 3](web-redesign/plans/03-shell-people.md) | Navigation and the directory keep their flows, permissions and links. The pilot delivers Quick actions, Access review and contextual detail. |
| 4. Remaining views       | [PRD 4](web-redesign/04-vistas.md)       | [Plan 4](web-redesign/plans/04-vistas.md)       | Each family has an inventory of routes and states, a visual comparison and tests for its flows.                                              |

The first piece up for review is **an isolated HTML gallery with Button, Input, Badge, Skeleton, a table and a menu**. It compares Erden Glass in light and dark with the Socio palette and checks that the other five share the contract. Implementation follows the order of the table. Deliverables 1 and 2 can share a visual review before the new default goes into a product release.

## Shared scope

- Cover the authenticated web app, sign-in, Docs and plugins' own surfaces. Keep the existing integration with native mobile, the public site and the install links.
- Keep the routes, permissions, data contracts and shortcuts each flow uses. Quick actions and Access review present actions and facts that each module can already provide.
- Prepare three HTML alternatives when a new design is requested for a view. Adopting an agreed pattern can proceed by migration. People Desk already has a chosen direction that can be refined.
- Keep Socio's rule of using color for module identity, priority or status, with text or an icon when it conveys information. Use microinteractions to signal a response, an opening or a state change. [Earlier Socio review](https://brain.ingenioventures.com/issues/CB-308)

## Decisions proposed for review

| Decision                                                                                                 | Reason                                                                                                      |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Colors and materials in CSS, shared primitives                                                           | Keeps the component APIs and the accessible shadcn/Radix controls.                                          |
| The seven lightweight palettes ship in the initial CSS                                                   | Allows instant switching. The build will measure the compressed size, and heavy assets can load separately. |
| Color preference stored on the server with a session. The legacy browser value applies outside a session | The legacy value has no owner, and two people can use the same browser.                                     |
| Access review starts with expired invitations and service accounts that already have a warning available | Shows actionable data the product already knows and keeps the pilot's scope.                                |

The other loading option is to send the CSS for one theme at a time over the network. It is described in the [appearance PRD](web-redesign/01-apariencia.md). It will be reconsidered if measurement shows a meaningful download cost. The original audit and the People Desk prototype are available as local artifacts in `artifacts/web-redesign/` and `artifacts/people-design/`.

Deliverables are linked to the Issues board when their execution starts. [CB-308](https://brain.ingenioventures.com/issues/CB-308) is the visual reference and [CB-419](https://brain.ingenioventures.com/issues/CB-419) is a known regression to verify when touching the plugins' scheme.
