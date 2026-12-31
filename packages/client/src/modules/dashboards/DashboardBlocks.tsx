import { DashboardBlocks as SharedBlocks, type DashboardBlocksProps } from '@socio/plugin-ui/blocks';

import { editorsHint, useReaderWords } from './block-error';

export { useVersusWords, xOf } from '@socio/plugin-ui/blocks';
export type BlocksProps = DashboardBlocksProps & {
    /** They may edit the dashboard: a refusal also says what the server said of the query. */
    canEdit?: boolean;
};

/**
 * The workspace's dashboard blocks: `@socio/plugin-ui/blocks`' one
 * implementation (CB-452, step 15d), with a block's refusal in words for
 * who looks at the figures, not for who wrote the query.
 */
export function DashboardBlocks({ canEdit = false, ...props }: BlocksProps) {
    const words = useReaderWords();
    return <SharedBlocks blockErrorText={words} {...(canEdit ? { blockErrorHint: editorsHint } : {})} {...props} />;
}
