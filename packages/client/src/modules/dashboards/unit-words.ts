import { useTranslation } from '@socio/i18n/react';
import { currencyName } from '@socio/shared/locale';
import type { MetricUnit } from '@socio/shared/metrics/units';

/** A metric's unit in the reader's words: "US dollars, collected". */
export function useUnitWords(): (unit: MetricUnit) => string {
    const { t } = useTranslation(['dashboards']);
    return (is) =>
        is.unit === 'money'
            ? t(`dashboards:review.money.${is.basis}`, { currency: currencyName(is.currency) })
            : t(`dashboards:review.unit.${is.unit}`);
}
