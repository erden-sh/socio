import { Link } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import type { NewerPart } from '@socio/shared/metrics/api';

/**
 * That a ratio uses parts with a newer definition, one quiet line that leads to its figures over them. For its
 * owner, wherever the ratio is shown: the server tells nobody else (`newerParts`). Not of those they chose to keep.
 */
export function NewerPartsLine({
    ratio,
    parts,
    className,
}: {
    ratio: { metric: string; label: string };
    parts: readonly NewerPart[] | undefined;
    className?: string;
}) {
    const { t } = useTranslation(['dashboards']);
    const names = (parts ?? []).filter(({ kept }) => !kept).map(({ label }) => label);
    return names.length === 0 ? null : (
        <p data-slot="newer-parts-line" className={className}>
            {t('dashboards:newer.parts', { count: names.length, ratio: ratio.label, names })}{' '}
            <Link
                to={`/metrics/${encodeURIComponent(ratio.metric)}/newer-parts`}
                className="font-medium text-foreground underline underline-offset-4"
            >
                {t('dashboards:newer.compare')}
            </Link>
        </p>
    );
}
