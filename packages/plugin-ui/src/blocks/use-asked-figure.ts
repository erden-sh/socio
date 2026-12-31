import { useEffect, useRef, useState } from 'react';

/** As long as someone looking at the words waits for a figure beside them; then the words stand alone. */
export const FIGURE_WAIT_MS = 10_000;

/**
 * A figure asked for once `key` is there, and dropped with it: nothing while it
 * is on its way, nor when it takes too long or fails. What it would add to is
 * there already, so neither is said.
 */
export function useAskedFigure<Figure>(
    key: string | undefined,
    ask: (signal: AbortSignal) => Promise<Figure | undefined>,
): Figure | undefined {
    const [found, setFound] = useState<{ key: string; figure: Figure | undefined }>();
    const asking = useRef(ask);
    asking.current = ask;
    useEffect(() => {
        if (key === undefined) {
            return;
        }
        const ended = new AbortController();
        const timer = setTimeout(() => ended.abort(), FIGURE_WAIT_MS);
        asking.current(ended.signal).then(
            (figure) => {
                clearTimeout(timer);
                if (!ended.signal.aborted) {
                    setFound({ key, figure });
                }
            },
            () => clearTimeout(timer),
        );
        return () => {
            clearTimeout(timer);
            ended.abort();
            setFound(undefined);
        };
    }, [key]);
    return key !== undefined && found?.key === key ? found.figure : undefined;
}
