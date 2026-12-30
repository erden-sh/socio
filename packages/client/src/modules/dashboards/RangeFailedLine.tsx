import { useTranslation } from '@socio/i18n/react';
import { useRangeWords } from '@socio/plugin-ui/blocks';
import { keptTime } from '@socio/shared/dashboards/kept';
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
    const { t } = useTranslation(['dashboards']);
    const { within } = useRangeWords();
    return (
        <span>
            {t(failed.busy ? 'dashboards:range.failed-busy' : 'dashboards:range.failed', {
                wanted: within(failed.wanted),
                shown: within(shown),
                since: keptTime(at),
            })}
        </span>
    );
}
