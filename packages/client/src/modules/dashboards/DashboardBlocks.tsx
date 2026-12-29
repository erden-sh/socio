import { useCallback } from 'react';

import { useTranslation } from '@socio/i18n/react';
import {
    DashboardBlocks as SharedBlocks,
    type BlockErrorText,
    type DashboardBlocksProps,
} from '@socio/plugin-ui/blocks';
import { DASHBOARD_RUN_CODES } from '@socio/shared/dashboards/api';

import { useErrorText } from '../../i18n/error-text';
import { ApiError } from '../../lib/api';

export { useVersusWords, xOf } from '@socio/plugin-ui/blocks';
export type BlocksProps = DashboardBlocksProps;

/**
 * The workspace's dashboard blocks: `@socio/plugin-ui/blocks`' one
 * implementation (CB-452, step 15d), with a block's refusal translated
 * from its code as every workspace error is.
 */
export function DashboardBlocks(props: BlocksProps) {
    const { t } = useTranslation(['dashboards']);
    const errorText = useErrorText(['dashboards', 'dataspace']);
    const blockErrorText = useCallback<BlockErrorText>(
        (code, message) =>
            // For who looks at the figures, not for who asked for a query.
            code === DASHBOARD_RUN_CODES.analyticsBusy
                ? t('dashboards:page.busy')
                : errorText(new ApiError(message ?? '', 200, code), '') || undefined,
        [errorText, t],
    );
    return <SharedBlocks blockErrorText={blockErrorText} {...props} />;
}
