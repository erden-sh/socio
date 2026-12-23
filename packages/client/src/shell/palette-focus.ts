import { useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigation } from 'react-router';

/**
 * The view's landmark: the page's `<main>`, else the view itself. It
 * keeps `tabindex="-1"`: focusable from here, never a Tab stop (without
 * it the browser takes the focus back to the body).
 */
function focusView() {
    const view = document.querySelector<HTMLElement>('[data-view-canvas]');
    const target = view?.querySelector<HTMLElement>('main') ?? view;
    if (!target) {
        return;
    }
    if (!target.hasAttribute('tabindex')) {
        target.tabIndex = -1;
    }
    target.focus({ preventScroll: true });
}

/**
 * Whether the opener can take the focus back: still in the page, and not
 * in a dialog or sheet on its way out (the phone's sidebar sheet closes
 * as its Search opens the palette; while it fades out Search is still
 * there, but the focus would go with it).
 */
const available = (opener: HTMLElement) =>
    opener.isConnected && !opener.closest('[role="dialog"][data-state="closed"]');

interface Opening {
    /** What had the focus when it opened: the ⌘K press's element, Search or ⋯. */
    opener: HTMLElement | null;
    /** The location it opened on. */
    from: string;
    /** Closed by choosing a result, which may navigate later (New chat waits for the server). */
    picked: boolean;
}

/**
 * Where the focus goes when the palette closes (CB-484). The dialog has
 * no trigger of its own (⌘K, the sidebar's Search and the header's ⋯
 * open it), so Radix would leave the focus on the body. Escape, a click
 * outside or a result that stays here give it back to what had it when
 * the palette opened; a result that goes to another page gives it to
 * that page's landmark, as does an opener that has gone (Search in the
 * phone's sidebar sheet, which closes). `picked` marks a close by a
 * result: call it before the result runs.
 */
export function usePaletteFocus(open: boolean, dialog: () => Element | null | undefined) {
    const location = useLocation();
    const idle = useNavigation().state === 'idle';
    const opening = useRef<Opening | null>(null);
    const capture = useEffectEvent(() => {
        const active = document.activeElement;
        opening.current = {
            opener: active instanceof HTMLElement && active !== document.body ? active : null,
            from: location.key,
            picked: false,
        };
    });
    // Before the dialog moves the focus in: its content mounts a render later (Radix's portal).
    useLayoutEffect(() => {
        if (open) {
            capture();
        }
    }, [open]);
    const settle = useEffectEvent(() => {
        const current = opening.current;
        if (open || !current || !idle) {
            return;
        }
        const active = document.activeElement;
        // On the body, or still in the closing dialog (it fades out).
        const lost = !active || active === document.body || !!dialog()?.contains(active);
        if (location.key !== current.from) {
            // A new page: its landmark, unless something on it took the focus already.
            if (lost || active === current.opener) {
                focusView();
            }
            opening.current = null;
            return;
        }
        if (lost && current.opener) {
            if (available(current.opener)) {
                current.opener.focus({ preventScroll: true });
            }
            if (document.activeElement !== current.opener) {
                focusView();
            }
        }
        // A result may still navigate (after a server call): wait for that location.
        if (!current.picked) {
            opening.current = null;
        }
    });
    useEffect(() => settle(), [open, idle, location.key]);
    return {
        picked: () => {
            if (opening.current) {
                opening.current.picked = true;
            }
        },
    };
}
