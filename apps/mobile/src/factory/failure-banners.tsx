import type { ResourceState } from '../net/factory/resource';
import { Banner } from '../ui';

import { failureNotes, RETRY } from './failure-view';

/**
 * What these reads' failures say (board X2): a temporary one as a quiet info line with Retry over what still
 * shows, never red; a lasting one as a red banner in plain words (failure-view.ts). Retry reads every one that
 * failed for a while again (a second tap while they read only asks once more).
 */
export function FailureBanners({ states }: { readonly states: readonly ResourceState<unknown>[] }) {
    return (
        <>
            {failureNotes(states, Date.now()).map((note) => {
                const retry = note.retry;
                return note.tone === 'retry' ? (
                    <Banner
                        key={note.text}
                        tone="info"
                        testID="failure-retry"
                        {...(retry === undefined ? {} : { action: { label: RETRY, onPress: () => void retry() } })}
                    >
                        {note.text}
                    </Banner>
                ) : (
                    <Banner key={note.text} tone="error">
                        {note.text}
                    </Banner>
                );
            })}
        </>
    );
}
