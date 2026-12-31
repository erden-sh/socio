import { useTranslation } from '@socio/i18n/react';
import type { MetricUnit } from '@socio/shared/metrics/units';

import { Badge } from '@/components/ui/badge';

/** What kind of money a figure is, such as "Collected"; nothing for any other. */
export function Basis({ unit }: { unit: MetricUnit }) {
    const { t } = useTranslation(['dashboards']);
    return unit.unit === 'money' ? (
        <Badge variant="secondary">{t(`dashboards:explain.basis.${unit.basis}`)}</Badge>
    ) : null;
}
