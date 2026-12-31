import { Download } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import type { DatasetExportState } from '@socio/shared/data-types';

import { useErrorText } from '../../i18n/error-text';
import { api, ApiError } from '../../lib/api';

import { Button } from '@/components/ui/button';

/** How often it asks how an export goes. */
const ASK_MS = 1_000;
/** Answers that may fail to come, one after another, before it gives up: a connection that drops for a moment. */
const LOST = 5;

const pause = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
    });

/**
 * Exports a dataset, or one of its tables as CSV. The server makes the file
 * first, others' before it: the button says so meanwhile. Then the browser
 * downloads it. Leaving the page ends it.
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
    const [state, setState] = useState<DatasetExportState['state']>();
    const latest = useRef({ t, errorText });
    latest.current = { t, errorText };
    const page = useRef<AbortController>(undefined);
    useEffect(() => {
        const open = new AbortController();
        page.current = open;
        return () => open.abort();
    }, []);

    const run = async () => {
        const { signal } = page.current!;
        let one: DatasetExportState | undefined;
        const cancel = () => {
            if (one) {
                void fetch(`/api/data/exports/${one.id}`, { method: 'DELETE', keepalive: true }).catch(() => undefined);
            }
        };
        signal.addEventListener('abort', cancel, { once: true });
        // A closed tab unmounts nothing.
        window.addEventListener('pagehide', cancel);
        setState('making');
        try {
            one = await api<DatasetExportState>(
                `/data/datasets/${encodeURIComponent(datasetId)}/exports`,
                'POST',
                table === undefined ? { format: 'sqlite' } : { format: 'csv', table },
            );
            if (signal.aborted) {
                cancel();
                return;
            }
            for (let lost = 0; one.state !== 'ready';) {
                setState(one.state);
                await pause(ASK_MS, signal);
                if (signal.aborted) {
                    return;
                }
                try {
                    one = await api<DatasetExportState>(`/data/exports/${one.id}`, 'GET', undefined, signal);
                    lost = 0;
                } catch (error) {
                    if (signal.aborted) {
                        return;
                    }
                    if (error instanceof ApiError || ++lost === LOST) {
                        throw error;
                    }
                }
            }
            const link = document.createElement('a');
            link.href = `/api/data/exports/${one.id}/file`;
            link.download = '';
            link.click();
        } catch (error) {
            if (!signal.aborted) {
                const { t: say, errorText: text } = latest.current;
                toast.error(text(error, say('dataspace.dataset:exporting.failed')));
            }
        } finally {
            signal.removeEventListener('abort', cancel);
            window.removeEventListener('pagehide', cancel);
            if (!signal.aborted) {
                setState(undefined);
            }
        }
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
                onClick={() => state === undefined && void run()}
            >
                <Download className={state && 'animate-pulse'} /> {said ?? children}
            </Button>
            <span role="status" className="sr-only">
                {said}
            </span>
        </>
    );
}
