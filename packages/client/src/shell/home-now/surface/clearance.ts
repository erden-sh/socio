import { MARGIN, type Clear } from './geometry';

/** Between a control and what is fitted beside it. */
const GAP = 16;

/**
 * What covers the canvas now, measured where it is: its bar and notices at
 * the top, the zoom controls and the socio's box at the bottom, the gallery
 * at the side. They wrap, grow and come and go, so no size is assumed.
 */
export function clearance(view: HTMLElement): Clear {
    const box = view.getBoundingClientRect();
    const clear = { top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN };
    for (const over of view.ownerDocument.querySelectorAll<HTMLElement>('[data-covers]')) {
        const at = over.getBoundingClientRect();
        if (!at.height) {
            continue;
        }
        if (over.dataset.covers === 'top') {
            clear.top = Math.max(clear.top, at.bottom - box.top + GAP);
        } else if (over.dataset.covers === 'bottom') {
            clear.bottom = Math.max(clear.bottom, box.bottom - at.top + GAP);
        } else {
            // It slides in: where it will rest, not where it is on its way.
            clear.right = Math.max(clear.right, box.right - over.offsetLeft + GAP);
        }
    }
    return clear;
}
