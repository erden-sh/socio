import { useTranslation } from '@socio/i18n/react';
import type { MoneyBasis } from '@socio/shared/metrics/definition';

/** What kind of money a figure is and what that means, under what the figure means: "Collected: what was actually paid, not just ordered or invoiced." */
export function KindOfMoney({ basis }: { basis: MoneyBasis }) {
    const { t } = useTranslation(['blocks']);
    return (
        <p className="text-sm text-muted-foreground" data-slot="kind-of-money">
            {t(`blocks:meaning.kind.${basis}`)}
        </p>
    );
}
