import { useCallback } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { DASHBOARD_RUN_CODES } from '@socio/shared/dashboards/api';

import { useErrorText } from '../../i18n/error-text';
import { ApiError } from '../../lib/api';

const CODES = DASHBOARD_RUN_CODES;

/** The refusals whose own words are for who writes a query or runs the server. */
const FOR_READERS = {
    [CODES.analyticsBusy]: 'dashboards:page.busy',
    [CODES.queryTimeout]: 'dashboards:run.timeout',
    [CODES.analyticsTimeout]: 'dashboards:run.timeout',
    [CODES.analyticsOff]: 'dashboards:run.analytics-off',
    [CODES.rateLimited]: 'dashboards:run.rate-limited',
    [CODES.specProblems]: 'dashboards:run.spec-problems',
    [CODES.tableMissing]: 'dashboards:run.table-missing',
    [CODES.tooManyBuckets]: 'dashboards:run.too-many-buckets',
} as const;
const readersKey = (code: string | undefined) =>
    code !== undefined && Object.hasOwn(FOR_READERS, code) ? FOR_READERS[code as keyof typeof FOR_READERS] : undefined;

/** Those that whoever edits the dashboard can do something about, once they know the rest. */
const FOR_EDITORS: ReadonlySet<string | undefined> = new Set([
    CODES.queryTimeout,
    CODES.analyticsTimeout,
    CODES.analyticsOff,
    CODES.specProblems,
    CODES.tableMissing,
    CODES.tooManyBuckets,
]);

/** What the server said of a refusal, for someone who edits the dashboard; undefined where the reader's words say it all. */
export const editorsHint = (code: string | undefined, message: string | undefined) =>
    (FOR_EDITORS.has(code) && message) || undefined;

/** A block's refusal in words for who looks at its figures. `inRange`: they follow the page's date range. */
export function useReaderWords() {
    const { t } = useTranslation(['dashboards']);
    const errorText = useErrorText(['dashboards', 'dataspace']);
    return useCallback(
        (code: string | undefined, message: string | undefined, inRange = false) => {
            const key = readersKey(code);
            if (key === 'dashboards:run.timeout' && inRange) {
                return t('dashboards:run.timeout-range');
            }
            return key ? t(key) : errorText(new ApiError(message ?? '', 200, code), '') || undefined;
        },
        [errorText, t],
    );
}
