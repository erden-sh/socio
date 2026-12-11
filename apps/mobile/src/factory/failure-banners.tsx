import type { ResourceState } from '../net/factory/resource';
import { Banner } from '../ui';

import { failureNotes } from './failure-view';

/** The banners for these reads' failures (board X2): offline with the copy's time, or the broker's words. */
export function FailureBanners({ states }: { readonly states: readonly ResourceState<unknown>[] }) {
    return (
        <>
            {failureNotes(states, Date.now()).map((note) => (
                <Banner key={note.text} tone={note.tone}>
                    {note.text}
                </Banner>
            ))}
        </>
    );
}
