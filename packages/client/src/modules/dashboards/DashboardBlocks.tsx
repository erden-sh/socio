import { useCallback } from 'react';

import {
    DashboardBlocks as SharedBlocks,
    type BlockErrorText,
    type DashboardBlocksProps,
} from '@socio/plugin-ui/blocks';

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
    const errorText = useErrorText(['dashboards', 'dataspace']);
    const blockErrorText = useCallback<BlockErrorText>(
        (code, message) => errorText(new ApiError(message ?? '', 200, code), '') || undefined,
        [errorText],
    );
    return <SharedBlocks blockErrorText={blockErrorText} {...props} />;
}
