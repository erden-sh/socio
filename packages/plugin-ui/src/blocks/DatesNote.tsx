import { useTranslation } from '@socio/i18n/react';
import type { ReadDefinition } from '@socio/shared/dashboards/definition';
import { blockUnverified, type DashboardFigures } from '@socio/shared/dashboards/evaluate';
import { blockDates, guardDates, quotedDates, type Dates } from '@socio/shared/dashboards/range';
import type { ParamValues } from '@socio/shared/dashboards/resolve';

import { useRangeWords } from './range-words';

function Note({ text }: { text: string }) {
    return (
        <p className="block-note" data-slot="block-dates">
            {text}
        </p>
    );
}

/** The dates of what doesn't follow the range: "Its own dates: this month". */
function OwnDates({ dates }: { dates: Exclude<Dates, 'range'> }) {
    const { t } = useTranslation(['dashboards']);
    const { within } = useRangeWords();
    return (
        <Note
            text={
                dates === 'all' || dates === 'own'
                    ? t(`dashboards:dates.block-${dates}`)
                    : t('dashboards:dates.block', { dates: within(dates) })
            }
        />
    );
}

/** Under a text that quotes figures (`refs`): their dates, unless they all follow the range. */
export function QuotedDatesNote({
    def,
    refs,
    params,
    dateless,
}: {
    def: ReadDefinition;
    refs: readonly string[];
    params: ParamValues;
    dateless: (block: string) => boolean;
}) {
    const { t } = useTranslation(['dashboards']);
    const dates = quotedDates(def, refs, params, dateless);
    if (dates === undefined) {
        return null;
    }
    return dates === 'mixed' ? <Note text={t('dashboards:dates.block-mixed')} /> : <OwnDates dates={dates} />;
}

/**
 * On a dashboard with a date range, under a block: the dates it covers when
 * it doesn't follow the range, or else for which dates its figures are
 * checked, so a check over other dates never reads as one of these.
 */
export function DatesNote({
    def,
    name,
    params,
    figures,
}: {
    def: ReadDefinition;
    name: string;
    params: ParamValues;
    figures: DashboardFigures;
}) {
    const { t } = useTranslation(['dashboards']);
    const { within } = useRangeWords();
    const dates = blockDates(def, name, params);
    if (dates !== undefined && dates !== 'range') {
        return <OwnDates dates={dates} />;
    }
    const block = def.blocks[name];
    const guards = guardDates(def, name, params);
    // One that isn't passing already marks the block.
    if (!guards || !block || block.type === 'unsupported' || blockUnverified(block, figures)) {
        return null;
    }
    const others = guards.flatMap((one) => (one === 'range' ? [] : [within(one)]));
    return (
        <Note
            text={others.length ? t('dashboards:dates.checked-for', { dates: others }) : t('dashboards:dates.checked')}
        />
    );
}
