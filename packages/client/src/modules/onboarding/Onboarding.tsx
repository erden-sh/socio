import { DismissableLayer, Popper } from 'radix-ui/internal';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import {
    GUIDE_IDS,
    GUIDE_VERSION,
    type GuideId,
    type GuideProgress,
    type OnboardingPreferences,
} from '@socio/shared/onboarding';

import { onDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';
import { useHydrated } from '../../lib/client-only';
import { navigateOrLoad } from '../../shell/build-skew';
import { useHelpAnchor } from '../../shell/help-anchor';
import { useShell } from '../../shell/shell-context';
import { useModuleContext, useModules } from '../context';

import { OPEN_GUIDES } from './events';
import { availableGuides, type Guide } from './guides';
import { TourLayer } from './TourLayer';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

/**
 * A chat's or a room's own view, with its composer at the bottom: the
 * offer would cover the composer and the status line above it in the
 * bottom corner, or the conversation from the header. It waits for
 * another page (CB-219).
 */
export const chatView = (pathname: string) => /^\/(chats\/[^/]+|dots\/[^/]+\/new)\/?$/.test(pathname);

/**
 * Where the offer opens from the header's Help button (CB-308): under the
 * button, and below the page's own title row when it has one
 * (`[data-offer-clear]`: Home's title and its New chat button), so the
 * offer never covers New chat at any width (CB-482). The anchor spans
 * from Help down to the row's bottom, so in a window too short for the
 * offer below, flipping above the anchor would leave it off screen: it
 * stays below, cut at the window's edge, and New chat stays clear.
 * Measured each time the popover places itself, so a row that renders or
 * reflows later is still cleared; a row scrolled up under the header
 * leaves it under Help.
 */
export function offerAnchor(help: HTMLElement): { getBoundingClientRect: () => DOMRect } {
    return {
        getBoundingClientRect() {
            const button = help.getBoundingClientRect();
            const row = document.querySelector('[data-offer-clear]')?.getBoundingClientRect();
            // The popover's top is the anchor's bottom (plus its offset).
            const bottom = Math.max(button.bottom, row?.bottom ?? button.bottom);
            return DOMRect.fromRect({
                x: button.left,
                y: button.top,
                width: button.width,
                height: bottom - button.top,
            });
        },
    };
}

/** The offer's words: start or continue the guide, or skip it (`onboarding`, on demand). */
const OfferContent = onDemand(
    ['onboarding'],
    function OfferContent({
        resumable,
        hint,
        start,
        skip,
    }: {
        resumable: boolean;
        /** Where to find it later: under the header's Help button. */
        hint: boolean;
        start: () => void;
        skip: () => void;
    }) {
        const { t } = useTranslation(['onboarding']);
        return (
            <>
                <strong className="font-medium">
                    {resumable ? t('onboarding:offer.title-continue') : t('onboarding:offer.title')}
                </strong>
                <p className="text-sm text-muted-foreground">{t('onboarding:offer.description')}</p>
                <div className="flex flex-wrap gap-2">
                    <Button onClick={start}>
                        {resumable ? t('onboarding:offer.continue') : t('onboarding:offer.start')}
                    </Button>
                    <Button variant="ghost" onClick={skip}>
                        {t('onboarding:offer.skip')}
                    </Button>
                </div>
                {hint && <p className="text-xs text-muted-foreground">{t('onboarding:offer.later')}</p>}
            </>
        );
    },
);

/** The offer's frame, labeled, once its words are in. */
const OfferFrame = onDemand(
    ['onboarding'],
    function OfferFrame({ children }: { children: (label: string) => ReactNode }) {
        const { t } = useTranslation(['onboarding']);
        return children(t('onboarding:offer.label'));
    },
);

/** The guides to choose from, opened from Help (`onboarding`, on demand). */
const GuidesMenu = onDemand(
    ['onboarding'],
    function GuidesMenu({
        guides,
        progress,
        open,
        onOpenChange,
        choose,
    }: {
        guides: readonly Guide[];
        progress: OnboardingPreferences;
        open: boolean;
        onOpenChange: (open: boolean) => void;
        choose: (id: GuideId, restart?: boolean) => void;
    }) {
        const { t } = useTranslation(['onboarding']);
        return (
            <Dialog open={open} onOpenChange={onOpenChange}>
                <DialogContent className="max-h-[85dvh] overflow-y-auto">
                    <DialogHeader>
                        <DialogTitle>{t('onboarding:menu.title')}</DialogTitle>
                        <DialogDescription>{t('onboarding:menu.description')}</DialogDescription>
                    </DialogHeader>
                    <a className="text-sm underline" href="/docs" target="_blank" rel="noopener">
                        {t('onboarding:menu.help-center')}
                    </a>
                    {guides.map((g) => {
                        const title = t(`onboarding:guides.${g.id}.title`);
                        return (
                            <section key={g.id} className="grid gap-2 border-t pt-3" aria-label={title}>
                                <h3 className="font-medium">{title}</h3>
                                <p className="text-sm text-muted-foreground">
                                    {t(`onboarding:guides.${g.id}.description`)}
                                </p>
                                <div className="flex flex-wrap gap-2">
                                    <Button onClick={() => choose(g.id)}>
                                        {progress[g.id]?.version === GUIDE_VERSION &&
                                        progress[g.id]?.status !== 'completed'
                                            ? t('onboarding:menu.continue', { guide: title })
                                            : t('onboarding:menu.start', { guide: title })}
                                    </Button>
                                    {progress[g.id] && (
                                        <Button variant="outline" onClick={() => choose(g.id, true)}>
                                            {t('onboarding:menu.restart', { guide: title })}
                                        </Button>
                                    )}
                                </div>
                            </section>
                        );
                    })}
                </DialogContent>
            </Dialog>
        );
    },
);

/** The progress couldn't be saved: why, and Retry (`onboarding`, on demand). */
const SaveError = onDemand(['onboarding'], function SaveError({ retry }: { retry: () => void }) {
    const { t } = useTranslation(['onboarding']);
    return (
        <div role="alert" className="fixed right-3 bottom-3 z-50 max-w-sm rounded-lg border bg-card p-3 text-sm">
            {t('onboarding:save-failed')}
            <Button size="sm" variant="outline" onClick={retry}>
                {t('onboarding:retry')}
            </Button>
        </div>
    );
});

/** The guide asked for isn't this person's (`onboarding`, on demand). */
const Unavailable = onDemand(['onboarding'], function Unavailable({ close }: { close: () => void }) {
    const { t } = useTranslation(['onboarding']);
    return (
        <section role="status" className="fixed right-3 bottom-3 z-50 rounded-lg border bg-card p-3">
            {t('onboarding:unavailable')}
            <Button onClick={close}>{t('onboarding:close')}</Button>
        </section>
    );
});

/**
 * One controller per signed-in person; preferences, not a browser flag, own
 * dismissal. Its words load on demand (`onboarding`, and the tour's
 * `onboarding.tour`), only once it shows something.
 */
export function Onboarding() {
    const shell = useShell();
    const context = useModuleContext();
    const modules = useModules();
    const hydrated = useHydrated();
    const navigate = useNavigate();
    const location = useLocation();
    // A step's page may name a tab (`?tab=`): the address with its query.
    const here = location.pathname + location.search;
    // The poll can replace context every 3s. Equivalent definitions must not
    // destroy/refocus a running guide (or steal focus from a person's draft).
    const definitions = JSON.stringify(availableGuides(context, modules));
    const guides = useMemo(() => JSON.parse(definitions) as ReturnType<typeof availableGuides>, [definitions]);
    const [progress, setProgress] = useState<OnboardingPreferences>(shell.workspace.preferences?.onboarding ?? {});
    const [menu, setMenu] = useState(false);
    // Once opened, the menu stays mounted, so it can animate closed.
    const [menuOpened, setMenuOpened] = useState(false);
    const [active, setActive] = useState<{ id: GuideId; stepId: string }>();
    // The last save failed: shown until one succeeds.
    const [saveError, setSaveError] = useState(false);
    // The offer opens from the header's Help button (CB-308), where it
    // stays reachable after Skip; without a header, the bottom corner.
    const helpButton = useHelpAnchor();
    const anchorRef = useMemo(() => ({ current: helpButton && offerAnchor(helpButton) }), [helpButton]);
    const queue = useRef(Promise.resolve());
    const alive = useRef(true);
    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
        };
    }, []);
    const go = navigateOrLoad((path: string) => void navigate(path));
    const remember = (id: GuideId, value: GuideProgress) => {
        setProgress((current) => ({ ...current, [id]: value }));
        queue.current = queue.current
            .catch(() => {})
            .then(async () => {
                if (!alive.current) {
                    return;
                }
                try {
                    await api('/preferences', 'PATCH', { onboarding: { [id]: value } });
                    if (alive.current) {
                        setSaveError(false);
                    }
                } catch {
                    if (alive.current) {
                        setSaveError(true);
                    }
                }
            });
    };
    const choose = (id: GuideId, restart = false) => {
        const guide = guides.find((g) => g.id === id);
        if (!guide) {
            return;
        }
        const saved = progress[id];
        const step =
            (!restart &&
                saved?.status !== 'completed' &&
                saved?.version === GUIDE_VERSION &&
                guide.steps.find((s) => s.id === saved.stepId)) ||
            guide.steps[0];
        setMenu(false);
        setActive({ id, stepId: step.id });
        remember(id, {
            version: GUIDE_VERSION,
            status: 'in_progress',
            stepId: step.id,
        });
        if (step.path && step.path !== here) {
            go(step.path);
        }
    };
    useEffect(() => {
        const open = (event: Event) => {
            const id: unknown = (event as CustomEvent).detail;
            // The menu is always accessible; role/feature checks are repeated on start.
            if (typeof id === 'string' && GUIDE_IDS.includes(id as GuideId)) {
                choose(id as GuideId);
            } else {
                setActive(undefined);
                setMenu(true);
                setMenuOpened(true);
            }
        };
        window.addEventListener(OPEN_GUIDES, open);
        return () => window.removeEventListener(OPEN_GUIDES, open);
    });
    const guide = active && guides.find((g) => g.id === active.id);
    const index = guide?.steps.findIndex((s) => s.id === active?.stepId) ?? -1;
    const stop = (status: 'dismissed' | 'completed') => {
        if (active) {
            remember(active.id, {
                version: GUIDE_VERSION,
                status,
                stepId: active.stepId,
            });
        }
        setActive(undefined);
    };
    const move = (next: number) => {
        if (!guide) {
            return;
        }
        const step = guide.steps[next];
        if (!step) {
            return stop('completed');
        }
        setActive({ id: guide.id, stepId: step.id });
        remember(guide.id, {
            version: GUIDE_VERSION,
            status: 'in_progress',
            stepId: step.id,
        });
        if (step.path && step.path !== here) {
            go(step.path);
        }
    };
    const unseen = progress['getting-started']?.version !== GUIDE_VERSION;
    const resumable = progress['getting-started']?.status === 'in_progress';
    // "Not now": Skip, Escape or a click elsewhere. Saved for the person like
    // Skip always was, so the offer doesn't come back on the next page load;
    // Help → Help and guides still has the guide (socio-151).
    const notNow = () => {
        remember('getting-started', {
            version: GUIDE_VERSION,
            status: 'dismissed',
            stepId: progress['getting-started']?.stepId ?? 'welcome',
        });
    };
    const offer = (
        <OfferContent resumable={resumable} hint={!!helpButton} start={() => choose('getting-started')} skip={notNow} />
    );
    return (
        <>
            {hydrated &&
                !active &&
                !menu &&
                (unseen || resumable) &&
                !chatView(location.pathname) &&
                (helpButton ? (
                    // Under the header the offer covers the page's top-right controls
                    // (a board's view switch, New issue), so it opens by itself only
                    // on Home; elsewhere Help → Help and guides has it.
                    location.pathname === '/' && (
                        <OfferFrame>
                            {(label) =>
                                // A non-modal region, not a Popover: Radix's popover adds focus
                                // guards at the page's edges, which took the first Tab from
                                // Skip to content (socio-151). Placed in the DOM inside the Help
                                // anchor, it comes right after Help in tab order.
                                createPortal(
                                    <Popper.Root>
                                        <Popper.Anchor virtualRef={anchorRef} />
                                        <DismissableLayer.Root
                                            asChild
                                            // An offer, not a question: it doesn't take the focus.
                                            // Anchored under the header it sits over the page's own
                                            // controls, so a click elsewhere (or Escape) means "not
                                            // now", like Skip, and the click still reaches what it
                                            // was aimed at. Tabbing past it leaves it open.
                                            onFocusOutside={(event) => event.preventDefault()}
                                            onDismiss={notNow}
                                        >
                                            <Popper.Content
                                                role="region"
                                                aria-label={label}
                                                data-tour="onboarding-offer"
                                                side="bottom"
                                                align="end"
                                                sideOffset={8}
                                                collisionPadding={12}
                                                // Follows the title row as it renders and reflows (CB-482).
                                                updatePositionStrategy="always"
                                                className="z-50 grid w-[min(300px,calc(100vw-24px))] gap-2 rounded-xl border bg-card p-4 text-card-foreground shadow-lg outline-hidden"
                                            >
                                                {offer}
                                            </Popper.Content>
                                        </DismissableLayer.Root>
                                    </Popper.Root>,
                                    helpButton,
                                )
                            }
                        </OfferFrame>
                    )
                ) : (
                    <OfferFrame>
                        {(label) => (
                            <section
                                aria-label={label}
                                data-tour="onboarding-offer"
                                className="fixed right-3 bottom-3 z-30 grid w-[min(360px,calc(100vw-24px))] gap-2 rounded-xl border bg-card p-4 text-card-foreground shadow-lg"
                            >
                                {offer}
                            </section>
                        )}
                    </OfferFrame>
                ))}
            {saveError && (
                <SaveError
                    retry={() => {
                        for (const id of GUIDE_IDS) {
                            const p = progress[id];
                            if (p) {
                                remember(id, p);
                            }
                        }
                    }}
                />
            )}
            {menuOpened && (
                <GuidesMenu guides={guides} progress={progress} open={menu} onOpenChange={setMenu} choose={choose} />
            )}
            {hydrated && guide && index >= 0 && (
                <TourLayer
                    guide={guide}
                    index={index}
                    routeKey={location.key}
                    pathname={here}
                    move={move}
                    dismiss={() => stop('dismissed')}
                    complete={() => stop('completed')}
                    openPage={go}
                />
            )}
            {active && (!guide || index < 0) && <Unavailable close={() => setActive(undefined)} />}
        </>
    );
}
