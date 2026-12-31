import type { ReadDefinition } from '@socio/shared/dashboards/definition';
import { keptFigures } from '@socio/shared/dashboards/kept';
import { unrecordedNote, unrecordedOf, type UnrecordedReason } from '@socio/shared/dashboards/unrecorded';

import { webDashboards, type Words } from '../i18n/words';
import type { DashboardReadState } from '../sync/dashboard-reader';

/**
 * What a dashboard's screen says of its metrics that aren't recorded each night any more, in the web's words
 * (UnrecordedMetrics.tsx): one sentence, and for several a line for each day and reason. It comes with the first
 * figures, or with why there are none. They are called up to date only once a run answered and nothing shown is older.
 */
export function unrecordedLines(
    { dashboard, run, running, error }: Pick<DashboardReadState, 'dashboard' | 'run' | 'running' | 'error'>,
    definition: ReadDefinition | null,
): Words[] {
    if (!dashboard || !definition || (!run && !error)) {
        return [];
    }
    const current = run && !running && !error && !keptFigures(definition, run) ? run : undefined;
    const { count, read, lines } = unrecordedNote(unrecordedOf(dashboard.dashboard), current);
    const [first] = lines;
    if (!first) {
        return [];
    }
    const why = (reason: UnrecordedReason | undefined): NonNullable<Words['values']> =>
        reason ? { reason: webDashboards(`unrecorded.why.${reason}`) } : {};
    const how = read ? 'read' : 'stopped';
    if (count === 1) {
        return [
            webDashboards(`unrecorded.one.${how}${first.reason ? '-why' : ''}`, {
                metric: first.metrics[0]!,
                day: first.day,
                ...why(first.reason),
            }),
        ];
    }
    return [
        webDashboards(`unrecorded.several.${how}`, { count }),
        ...lines.map(({ reason, metrics, day }) =>
            webDashboards(`unrecorded.line${reason ? '-why' : ''}`, { metrics, day, ...why(reason) }),
        ),
    ];
}
