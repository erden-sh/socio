import { useCallback, useEffect, useState } from 'react';

import { withDeadline } from '../net/factory/deadline';
import { type ApprovalDetail, type BrokerConnection, isTemporary, loadApprovalDetail } from '../net/factory/waiting';
import { Banner } from '../ui';

import { RETRY } from './failure-view';

// An approval's whole request and folder, read before it can be approved (Waiting card, Inbox sheet, a chat's
// panel, a session's question sheet). Approve stays off until it has loaded, so nothing is approved half seen.
// A temporary failure (offline, a 5xx, no answer in 20 s) is a quiet line with Retry that reads it again
// (owner, build 6023); a lasting one is red, in plain words. Either way it can only be denied until it loads.

export type DetailState =
    | { readonly kind: 'none' }
    | { readonly kind: 'loading' }
    | { readonly kind: 'ready'; readonly detail: ApprovalDetail }
    | { readonly kind: 'failed'; readonly message: string; readonly temporary: boolean };

/** Approval `id`'s whole request (none for a null id), with a retry that reads it again. */
export function useApprovalDetail(
    connection: BrokerConnection,
    id: number | null,
): { readonly detail: DetailState; readonly retry: () => void } {
    const [state, setState] = useState<DetailState>(id === null ? { kind: 'none' } : { kind: 'loading' });
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        if (id === null) {
            return undefined;
        }
        const abort = new AbortController();
        withDeadline((signal) => loadApprovalDetail(connection, id, signal), abort.signal).then(
            (detail) => {
                if (!abort.signal.aborted) {
                    setState({ kind: 'ready', detail });
                }
            },
            (error: unknown) => {
                if (!abort.signal.aborted) {
                    setState({
                        kind: 'failed',
                        message: error instanceof Error ? error.message : '',
                        temporary: isTemporary(error) || !(error instanceof Error),
                    });
                }
            },
        );
        return () => abort.abort();
    }, [connection, id, attempt]);
    const retry = useCallback(() => {
        setState((now) => (now.kind === 'failed' ? { kind: 'loading' } : now));
        setAttempt((count) => count + 1);
    }, []);
    return { detail: state, retry };
}

/** Until the whole request loads, it can only be denied. */
export const DETAIL_NOT_LOADED = "Couldn't load the full request just now. Until it loads, it can only be denied.";
export const DETAIL_FAILED = 'The full request could not be loaded, so it can only be denied.';

/** What a failed detail read says: quiet with Retry when it may pass, red when it won't; nothing otherwise. */
export function DetailFailure({
    detail,
    retry,
    testID,
}: {
    readonly detail: DetailState;
    readonly retry: () => void;
    readonly testID?: string;
}) {
    if (detail.kind !== 'failed') {
        return null;
    }
    return detail.temporary ? (
        <Banner tone="info" testID={testID} action={{ label: RETRY, onPress: retry }}>
            {DETAIL_NOT_LOADED}
        </Banner>
    ) : (
        <Banner tone="error" testID={testID}>
            {detail.message === '' ? DETAIL_FAILED : `${DETAIL_FAILED} ${detail.message}`}
        </Banner>
    );
}
