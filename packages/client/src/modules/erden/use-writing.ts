import { useEffect, useEffectEvent } from 'react';

/**
 * Says while fields are open, so that whatever is read meanwhile waits, and
 * when they no longer are: also when someone leaves for another part of the page.
 */
export function useWriting(writing: boolean, onWriting: (writing: boolean) => void) {
    const say = useEffectEvent(onWriting);
    useEffect(() => {
        if (writing) {
            say(true);
            return () => say(false);
        }
    }, [writing]);
}
