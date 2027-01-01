/** How long after `beforeunload` the page still counts as being left. */
const LEAVING_MS = 10_000;

/**
 * Leaving a page makes the browser cancel the files still under way. In
 * Firefox and Safari a reload took that for a loss (React Router reloads at
 * once when a route's file fails), and the reload canceled the leaving: the
 * person landed on the old page again (socio-269).
 *
 * So a reload by code waits while the page is being left. If the page is still
 * here 10 s later (it was a download, or someone pressed Stop), it reloads
 * once, unless something was typed. This needs the browser's Navigation API;
 * without it, everything is as before.
 */
export function holdReloadWhileLeaving(reload = () => location.reload()): () => void {
    let leftAt = -Infinity;
    let held = false;
    const rest = () => leftAt + LEAVING_MS - performance.now();
    const onLeave = () => {
        leftAt = performance.now();
    };
    // Back from the browser's memory: here to stay.
    const onShow = (event: PageTransitionEvent) => {
        if (event.persisted) {
            leftAt = -Infinity;
        }
    };
    const onNavigate = (event: NavigateEvent) => {
        if (event.navigationType !== 'reload' || event.userInitiated || !event.cancelable || rest() <= 0) {
            return;
        }
        event.preventDefault();
        if (!held) {
            held = true;
            setTimeout(() => {
                held = false;
                if (!window.__socioTyped?.()) {
                    // Being left again by now? Then this one is held as well.
                    reload();
                }
            }, rest());
        }
    };
    const { navigation } = window as { navigation?: Navigation };
    window.addEventListener('beforeunload', onLeave);
    window.addEventListener('pageshow', onShow);
    navigation?.addEventListener('navigate', onNavigate);
    return () => {
        window.removeEventListener('beforeunload', onLeave);
        window.removeEventListener('pageshow', onShow);
        navigation?.removeEventListener('navigate', onNavigate);
    };
}
