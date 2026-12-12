/** Calls `run` once, `delayMs` after the last `call`: a burst of the broker's signals reads the list once. */
export function debounced(run: () => void, delayMs: number) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    return {
        call: () => {
            if (timer !== null) {
                clearTimeout(timer);
            }
            timer = setTimeout(() => {
                timer = null;
                run();
            }, delayMs);
        },
        cancel: () => {
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
        },
    };
}
