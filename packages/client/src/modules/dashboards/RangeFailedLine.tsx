import { useRangeWords } from '@socio/plugin-ui/blocks';
import { keptTime } from '@socio/shared/dashboards/kept';
import { rangeFailedLine } from '@socio/shared/dashboards/range-lines';
import type { QueryWindow } from '@socio/shared/dataset-query/spec';

/** A date range whose figures couldn't be read; `busy`: too much was asked for at once. */
export interface RangeFailed {
    /** Which run it was, so the same outcome is said again. */
    n: number;
    wanted: QueryWindow;
    busy: boolean;
}

/** What the page's header says after going back from it: which figures it shows, and since when. */
export function RangeFailedLine({ failed, shown, at }: { failed: RangeFailed; shown: QueryWindow; at: number }) {
    const said = useRangeWords();
    return <span>{said(rangeFailedLine(failed, shown, keptTime(at)))}</span>;
}
