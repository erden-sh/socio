import { useTranslation } from '@socio/i18n/react';
import type { BucketCut } from '@socio/shared/dataset-query/result';

/** The word beside a period that isn't whole: "Partial, 4 of 7 days", or "Partial" where the days aren't known. */
export function usePartialMark(): (cut: BucketCut | undefined) => string {
    const { t } = useTranslation(['blocks']);
    return (cut) => (cut ? t('blocks:mark.partial-days', { done: cut.days, count: cut.of }) : t('blocks:mark.partial'));
}
