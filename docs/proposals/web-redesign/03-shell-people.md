# PRD 3 · Shell and People Desk

Proposal for review · [Program](../WEB-REDESIGN.md) · [Plan](plans/03-shell-people.md)

## Outcome

The shell gives the app a consistent structure. People Desk demonstrates that language in a view with dense data and actions that need attention. The redesign brings in the chosen prototype, the seven palettes and the existing administration flows.

## Shell and pilot requirements

| ID    | Requirement                                                                                                                                                                                                                                                                                 |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PI-01 | The sidebar, header, breadcrumb, global search and account menu use the visual base. Links, search and collapse shortcuts, connection status, notices, header actions and role-based access stay.                                                                                           |
| PI-02 | `/settings/people` keeps the directory, Groups and Service accounts, including links with parameters and the person detail. The directory keeps search, sorting and filters, with a table on desktop and cards on mobile.                                                                   |
| PI-03 | **Quick actions** shows Invite people, Create group and Create service account when they are enabled in the product. It links to the existing forms. Per-row actions and global search stay available in their context.                                                                     |
| PI-04 | **Access review** shows expired invitations and verifiable warnings for service accounts whose creator can no longer sign in, using the data already available. It leads to the existing view or action. The state distinguishes a complete review, partial information and a load failure. |
| PI-05 | The contextual detail links to the person's canonical profile or to the service account. Browser history can restore the corresponding tab or entity. Closing the detail returns focus to the control that opened it if it is still visible.                                                |
| PI-06 | Inviting, changing a role, deactivating, reactivating and managing groups or keys keep their confirmations, error handling, Better Auth restrictions and server checks. Keys and access links are shown only in the existing flows that hand them out.                                      |

**Example.** The administrator opens People and filters invitations. Access review shows which ones have expired. Choosing one takes them to the corresponding row or detail. From there they can use the action to issue a new link available in that context. A service account warning leads to its tab and its management context.

Review content starts with facts already present in People and Service accounts. Risk scores, new policies, bulk processing and authorization changes need their own product definition. [People flows](../PEOPLE-MANAGEMENT.md), [shell proposal](../WORKSPACE-SHELL.md)

## Acceptance

- An administrator uses the three tabs and the direct links to people and accounts. A member follows the current restrictions. Without Better Auth, the restrictions stay and Service accounts remains available as it is today.
- Each primary action opens the existing flow exactly once. When a request fails, the panel allows a retry or points to the view that did load. Without enough data, Access review keeps the known coverage visible.
- Deactivation shows its impact and asks for confirmation. Signing out an affected account and reactivation still pass the existing tests.
- Visual comparison with People Desk in Erden Glass and Socio in light and dark, with a basic check of the remaining five palettes. Keyboard, 390 px, desktop, long strings and Back/Forward navigation are part of the pass.
