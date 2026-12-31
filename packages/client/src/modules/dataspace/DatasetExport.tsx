import { Download } from 'lucide-react';
import { type ReactNode, useSyncExternalStore } from 'react';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';

import { useErrorText } from '../../i18n/error-text';
import { ApiError } from '../../lib/api';

import { exportState, onExports, startExport } from './dataset-exports';

import { Button } from '@/components/ui/button';

/**
 * Exports a dataset, or one of its tables as CSV. The server makes the file
 * first, others' before it: the button says so meanwhile, also when its person
 * comes back to it. Then the browser downloads the file.
 */
export function DatasetExport({
    datasetId,
    table,
    children,
    ...look
}: {
    datasetId: string;
    /** This table, as CSV; without it, the whole dataset as SQLite. */
    table?: string;
    /** The button's words. */
    children: ReactNode;
    size?: 'sm';
}) {
    const { t } = useTranslation(['dataspace.dataset']);
    const errorText = useErrorText(['dataspace']);
    const state = useSyncExternalStore(
        onExports,
        () => exportState(datasetId, table),
        () => undefined,
    );
    const failed = (error: unknown) => {
        const plain = t('dataspace.dataset:exporting.failed');
        // The server's words are for people; the browser's, of a lost connection, aren't.
        toast.error(error instanceof ApiError ? errorText(error, plain) : plain);
    };
    const said =
        state && t(state === 'waiting' ? 'dataspace.dataset:exporting.waiting' : 'dataspace.dataset:exporting.making');
    return (
        <>
            {/* Not `disabled`: whoever pressed it with the keyboard stays on it. */}
            <Button
                variant="outline"
                {...look}
                aria-disabled={state !== undefined}
                className="aria-disabled:opacity-60"
                onClick={() => void startExport(datasetId, table, failed)}
            >
                <Download className={state && 'animate-pulse'} /> {said ?? children}
            </Button>
            <span role="status" className="sr-only">
                {said}
            </span>
        </>
    );
}
