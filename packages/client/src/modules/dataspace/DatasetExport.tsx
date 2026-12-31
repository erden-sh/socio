import { Download } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import { readApiErrorBody } from '@socio/shared/api-error';

import { useErrorText } from '../../i18n/error-text';
import { ApiError, UNREADABLE_RESPONSE } from '../../lib/api';
import { saveFile } from '../../lib/files';

import { attachmentName } from './views/row-writes';

import { Button } from '@/components/ui/button';

/**
 * Exports a dataset, or one of its tables as CSV. The server makes the file
 * first, others' before it, and may refuse to: the button says that it is
 * being prepared, and a refusal is told, not downloaded. Leaving the page ends it.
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
    const [making, setMaking] = useState(false);
    const latest = useRef({ t, errorText });
    latest.current = { t, errorText };
    const page = useRef<AbortController>(undefined);
    useEffect(() => {
        const open = new AbortController();
        page.current = open;
        // Another dataset or table: its own export, not the one before.
        setMaking(false);
        return () => open.abort();
    }, [datasetId, table]);

    const run = async () => {
        const { signal } = page.current!;
        const format = table === undefined ? 'sqlite' : 'csv';
        const query = table === undefined ? '' : `?table=${encodeURIComponent(table)}`;
        setMaking(true);
        try {
            const path = `/api/data/datasets/${encodeURIComponent(datasetId)}/export.${format}${query}`;
            const response = await fetch(path, { signal });
            if (!response.ok) {
                const body = readApiErrorBody(await response.json().catch(() => undefined));
                throw new ApiError(body?.error ?? UNREADABLE_RESPONSE, response.status, body?.code, body?.params);
            }
            const name = attachmentName(response.headers.get('Content-Disposition'), `export.${format}`);
            saveFile(await response.blob(), name);
        } catch (error) {
            if (!signal.aborted) {
                const { t: say, errorText: text } = latest.current;
                const failed = say('dataspace.dataset:exporting.failed');
                toast.error(error instanceof ApiError ? text(error, failed) : failed);
            }
        } finally {
            if (!signal.aborted) {
                setMaking(false);
            }
        }
    };
    const said = making && t('dataspace.dataset:exporting.making');
    return (
        <>
            {/* Not `disabled`: whoever pressed it with the keyboard stays on it. */}
            <Button
                variant="outline"
                {...look}
                aria-disabled={making}
                className="aria-disabled:opacity-60"
                onClick={() => !making && void run()}
            >
                <Download className={making ? 'animate-pulse' : undefined} /> {said || children}
            </Button>
            <span role="status" className="sr-only">
                {said}
            </span>
        </>
    );
}
