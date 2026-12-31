import { useTranslation } from '@socio/i18n/react';
import type { CountChange, CountChanges } from '@socio/shared/dashboards/recount';
import { currencyName, listFormat } from '@socio/shared/locale';

/**
 * What a newer version counts otherwise, as the rest of a sentence. `now`: of
 * the newer one ("also leaves out “Gift cards”"); `still`: of what shows the
 * earlier one ("still counts “Gift cards”"). Nothing when all there is to say
 * is that it counts otherwise.
 */
export function useRecountWords(): (told: CountChanges | undefined, of: 'now' | 'still') => string | undefined {
    const { t } = useTranslation(['blocks']);
    const quoted = (names: string[]) => names.map((name) => t('blocks:recount.quoted', { name }));
    const said = (change: CountChange, of: 'now' | 'still'): string => {
        switch (change.what) {
            case 'leaves_out':
                return t(`blocks:recount.${of}.leaves-out.${change.how}`, { names: quoted(change.names) });
            case 'date':
                return change.from && change.to
                    ? t(`blocks:recount.${of}.date`, { from: change.from, to: change.to })
                    : t(`blocks:recount.${of}.date-unnamed`);
            case 'verified':
                return t(`blocks:recount.${of}.verified.${change.how}`);
            case 'table':
                return t(`blocks:recount.${of}.table`);
            case 'currency':
                return t(`blocks:recount.${of}.currency`, {
                    from: currencyName(change.from),
                    to: currencyName(change.to),
                });
            case 'part':
                return t(`blocks:recount.${of}.part`, { names: quoted(change.names) });
            // One a later server knows, too.
            default:
                return t(`blocks:recount.${of}.other`);
        }
    };
    return (told, of) => {
        if (!told?.changes.length || (of === 'now' && told.changes.every(({ what }) => what === 'other'))) {
            return undefined;
        }
        const parts = told.changes.map((change) => said(change, of));
        return listFormat({ type: 'conjunction' }).format([
            ...parts,
            ...(told.more ? [t(`blocks:recount.${of}.more`, { count: told.more })] : []),
        ]);
    };
}
