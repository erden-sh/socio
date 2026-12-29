import type { TFunction } from 'i18next';

import { keptTime, type KeptFigures } from '@socio/shared/dashboards/kept';

/** What the page's header says after a refresh that couldn't read every figure: which are older, and why. */
export function keptLine(t: TFunction<['dashboards']>, at: number, { all, later, count, since }: KeptFigures): string {
    const from = keptTime(since);
    if (all) {
        return t(later ? 'dashboards:page.kept-later' : 'dashboards:page.kept', { since: from });
    }
    return t(later ? 'dashboards:page.updated-kept-later' : 'dashboards:page.updated-kept', {
        time: keptTime(at),
        count,
        since: from,
    });
}
