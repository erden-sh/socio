import type { MouseEvent } from 'react';

import { useTranslation } from '@socio/i18n/react';

/** The id of the workspace's view region, where the skip link moves focus. */
export const WORKSPACE_CONTENT_ID = 'workspace-content';

/**
 * The workspace's first focus stop (CB-483): a link past the sidebar and the
 * header to the view. Hidden until it has focus. Narrow layouts leave it out:
 * their sidebar is a closed drawer, outside the tab order, so there is nothing
 * to skip.
 */
export function SkipToContent() {
    const { t } = useTranslation(['shell']);
    // Moves focus itself: following the hash would only scroll in some
    // browsers, and the router would see a navigation.
    const skip = (event: MouseEvent<HTMLAnchorElement>) => {
        const target = document.getElementById(WORKSPACE_CONTENT_ID);
        if (!target) {
            return;
        }
        event.preventDefault();
        target.focus();
    };
    // clip: auto as well: the build turns sr-only's clip-path into the older
    // clip, which not-sr-only doesn't undo.
    return (
        <a
            href={`#${WORKSPACE_CONTENT_ID}`}
            data-slot="skip-to-content"
            onClick={skip}
            className="sr-only max-md:hidden focus:not-sr-only focus:[clip:auto] focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:border focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
            {t('shell:skip-to-content')}
        </a>
    );
}
