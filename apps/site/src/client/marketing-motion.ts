const POSES: Readonly<Record<string, readonly [string, string]>> = {
    sebas: ['translate(-4px, -6px) rotate(-9deg)', 'translate(4px, -3px) rotate(7deg)'],
    flake: ['translate(4px, -9px) rotate(10deg)', 'translate(2px, -3px) rotate(-5deg)'],
    manny: ['translateY(-5px) rotate(-5deg)', 'translateY(-3px) rotate(4deg)'],
    lino: ['translateY(-8px) scaleY(1.05)', 'translateY(2px) scaleY(0.96)'],
    mingo: ['translateY(-4px) rotate(8deg)', 'rotate(-4deg)'],
    rulo: ['translate(6px, -7px) rotate(7deg)', 'translate(-3px, -2px) rotate(-5deg)'],
    iggy: ['translateY(2px) scale(1.05, 0.96)', 'translateY(-4px) scale(0.98, 1.02)'],
    rosy: ['translate(-3px, -6px) rotate(-7deg)', 'translate(3px, -4px) rotate(5deg)'],
};

export function startMarketingMotion(root: Document): void {
    const header = root.querySelector('.glass-header');
    const view = root.defaultView;
    if (!header || !view) {
        return;
    }
    const preference = view.matchMedia('(prefers-reduced-motion: no-preference)');
    const links = [...header.querySelectorAll<HTMLAnchorElement>('a[href*="#"]')].filter(
        (link) => link.origin === view.location.origin && link.pathname === view.location.pathname,
    );
    const gestures = new Map<HTMLImageElement, Animation>();
    let entrance: Animation[] = [];

    function reveal(hash: string): void {
        entrance.forEach((animation) => animation.cancel());
        entrance = [];
        if (!preference.matches) {
            return;
        }
        const section = root.getElementById(hash.slice(1));
        if (section) {
            entrance = [...section.querySelectorAll<HTMLElement>('[data-section-entry]:not([hidden])')].map(
                (part, index) =>
                    part.animate(
                        [
                            { opacity: 0.72, transform: 'translateY(12px)' },
                            { opacity: 1, transform: 'none' },
                        ],
                        {
                            duration: 320,
                            delay: index * 32,
                            easing: 'cubic-bezier(0.2, 0.75, 0.25, 1)',
                            fill: 'backwards',
                        },
                    ),
            );
        }
    }

    function syncLocation(hash: string): void {
        let selected = false;
        for (const link of links) {
            if (link.hash === hash) {
                link.setAttribute('aria-current', 'location');
                selected = true;
            } else {
                link.removeAttribute('aria-current');
            }
        }
        reveal(selected ? hash : '');
    }

    for (const link of links) {
        // A repeated visit to the same fragment doesn't dispatch hashchange.
        link.addEventListener('click', (event) => {
            if (
                !event.metaKey &&
                !event.ctrlKey &&
                !event.shiftKey &&
                !event.altKey &&
                link.hash === view.location.hash
            ) {
                reveal(link.hash);
            }
        });
    }
    view.addEventListener('hashchange', () => syncLocation(view.location.hash));
    syncLocation(view.location.hash);

    const firstEntrance = new Map<Element, () => void>();
    const visibility = new IntersectionObserver(
        (entries) => {
            for (const entry of entries) {
                if (entry.intersectionRatio >= 0.5) {
                    visibility.unobserve(entry.target);
                    firstEntrance.get(entry.target)?.();
                    firstEntrance.delete(entry.target);
                }
            }
        },
        { threshold: 0.5 },
    );

    for (const card of root.querySelectorAll<HTMLElement>('[data-socio]')) {
        const image = card.querySelector('img');
        const pose = POSES[card.dataset.socio ?? ''];
        if (!image || !pose) {
            continue;
        }

        const greet = () => {
            if (!preference.matches) {
                return;
            }
            gestures.get(image)?.cancel();
            gestures.set(
                image,
                image.animate(
                    [
                        { transform: 'none' },
                        { transform: pose[0], offset: 0.38 },
                        { transform: pose[1], offset: 0.67 },
                        { transform: 'none' },
                    ],
                    { duration: 520, easing: 'ease-in-out' },
                ),
            );
        };
        firstEntrance.set(image, greet);
        visibility.observe(image);

        card.addEventListener('pointerenter', (event) => {
            if (event.pointerType === 'mouse' || event.pointerType === 'pen') {
                greet();
            }
        });
        card.addEventListener('click', greet);
    }

    preference.addEventListener('change', () => {
        if (!preference.matches) {
            entrance.forEach((animation) => animation.cancel());
            gestures.forEach((animation) => animation.cancel());
        }
    });
}
