import { useEffect, useRef } from 'react';

// Whether a screen is still mounted, for an answer that comes after a tap: a
// request's callback asks it before it acts on the screen (navigates from it),
// since the person may have left while the request was out.

/** A check that answers false once the calling component has unmounted. */
export function useStillMounted(): () => boolean {
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    return () => mounted.current;
}
