/**
 * A dashboard a socio saved in the chat (`create_dashboard`,
 * `update_dashboard`): a same-tab event, so a list already on screen
 * (beside the Ask panel) reads again. Ids only; nothing leaves the tab.
 */
export const DASHBOARD_SAVED = 'socio:dashboard-saved';

export interface DashboardSaved {
    /** The saved dashboard's id. */
    id: string;
}

// The tool calls already told: a card renders many times, and once more
// each time its conversation is opened again.
const told = new Set<string>();
/** The most tool calls remembered; the oldest are forgotten first. */
const TOLD_MAX = 500;

/** Says once per tool call that it saved dashboard `id`. */
export function dashboardSaved(toolCallId: string, id: string) {
    if (told.has(toolCallId)) {
        return;
    }
    told.add(toolCallId);
    if (told.size > TOLD_MAX) {
        const oldest = told.values().next().value;
        if (oldest !== undefined) {
            told.delete(oldest);
        }
    }
    window.dispatchEvent(new CustomEvent<DashboardSaved>(DASHBOARD_SAVED, { detail: { id } }));
}

/** Calls `listener` for each dashboard saved in the chat; returns the unsubscribe. */
export function onDashboardSaved(listener: (saved: DashboardSaved) => void) {
    const handle = (event: Event) => listener((event as CustomEvent<DashboardSaved>).detail);
    window.addEventListener(DASHBOARD_SAVED, handle);
    return () => window.removeEventListener(DASHBOARD_SAVED, handle);
}
