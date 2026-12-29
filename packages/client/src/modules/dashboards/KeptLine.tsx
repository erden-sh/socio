import { useTranslation } from '@socio/i18n/react';
import { keptTime, type KeptFigures } from '@socio/shared/dashboards/kept';

/** What the page's header says after a refresh that couldn't read every figure: which are older, and why. */
export function KeptLine({ at, older }: { at: number; older: KeptFigures }) {
    const { t } = useTranslation(['dashboards']);
    const since = keptTime(older.since);
    if (!older.updated) {
        return <span>{t(older.later ? 'dashboards:page.kept-later' : 'dashboards:page.kept', { since })}</span>;
    }
    return (
        <span>
            {t(older.later ? 'dashboards:page.updated-kept-later' : 'dashboards:page.updated-kept', {
                time: keptTime(at),
                count: older.count,
                since,
            })}
        </span>
    );
}
