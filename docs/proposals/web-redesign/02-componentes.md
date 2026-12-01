# PRD 2 · Component foundation

Proposal for review · [Program](../WEB-REDESIGN.md) · [Plan](plans/02-componentes.md)

## Outcome

Design can compare working components before deciding how they will be used in each view. Socio and other React projects can use the same API and expect the same behavior across the seven themes. The internal gallery renders the implementation of [`@erden-sh/ui`](https://www.npmjs.com/package/@erden-sh/ui), which ships as JavaScript, types and compiled CSS.

## Requirements

| ID    | Requirement                                                                                                                                                                                                                                                    |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| UI-01 | The initial HTML gallery is reviewed first in Erden Glass and Socio, in light and dark. The development gallery switches between the seven palettes, light, dark and system, and contains examples with focus, error, loading and long content.                |
| UI-02 | The base defines type, size, spacing, density, radii, shadows, surfaces, focus and motion. Visible states have a clear purpose. Keep the module tones and pair important states with words or icons.                                                           |
| UI-03 | All 25 primitive families in the repository are represented. Start with Button, Input, Badge, Skeleton and Card. Continue with form controls, navigation, collections, feedback, menus and overlays.                                                           |
| UI-04 | The same piece keeps its props, role, keyboard, focus return and events when the appearance changes. The examples include disabled actions, errors, empty states, overlays and touch screens.                                                                  |
| UI-05 | The composition level demonstrates page structure, a form, a responsive table, list/detail, Quick actions and Access review. The last sample uses fictitious data. Views will be able to add actions with their permissions and follow the same state pattern. |
| UI-06 | Microinteractions communicate a press, an opening or a state change. States are tested with reduced motion, increased contrast and a solid fallback. The language is applied to the product with semantic roles that can be audited.                           |

## Minimum coverage

| Family                    | Pieces and states                                                                                                                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Actions, input and status | Button, Input, Textarea, Select, Checkbox, Switch, Badge, Avatar, Skeleton and Toaster. Common variants, icon buttons, selection, an invalid field, confirmation, error and waiting. |
| Surfaces and structure    | Card, Separator, Table and ScrollArea. A dense table, a table on mobile, long text and overflowing content.                                                                          |
| Navigation                | Breadcrumb, Sidebar, Tabs, Collapsible and Command. Current item, keyboard focus, truncation and mobile navigation.                                                                  |
| Overlays                  | AlertDialog, Dialog, DropdownMenu, Popover, Sheet and Tooltip. Opening, Escape, anchoring, position, focus return and destructive actions.                                           |

Quick actions groups a flow's actions. Access review presents a verifiable state with its explanation and an action or a link to the detail. Both share an anatomy from the gallery. Their first implementation with product data is defined in the [pilot PRD](03-shell-people.md).

## Acceptance

- A standalone React project can install the package and import its components and compiled styles.
- Visual review on desktop and 390 px mobile, light and dark, 200% zoom, reduced motion, reduced transparency and forced colors. Validate every theme in the gallery and save comparable samples of Erden Glass and Socio.
- Accessible interactions checked with keyboard and touch. Examples that need a pointer have an identifiable keyboard and touch path.
- The development gallery uses the real primitives and lives outside the production routes. Composite patterns are tested with variable content, empty states and errors.
- A dedicated check makes sure the new style of a shared primitive doesn't break expectations in its existing consumers. [Primitives](../../../packages/client/src/components/ui), [DataGrid](../../../packages/client/src/components/data-grid/DataGrid.tsx), [WorkspacePage](../../../packages/client/src/views/WorkspacePage.tsx)
