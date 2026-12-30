/**
 * What the Home before this one showed, as blocks that can be brought back:
 * the socios, every app, the counts at a glance and the latest chats.
 */
import type { ReactNode } from 'react';

import { Slot, useModuleContext, useModules } from '../../../modules/context';
import { launcherCards } from '../../../modules/derive';
import { AppRow, RecentChats, SocioCards } from '../../Home';

/** Scrolls inside its block; a wheel over it on the canvas doesn't zoom. */
const Scroll = ({ children }: { children: ReactNode }) => (
    <div data-scroll className="@container min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2">
        {children}
    </div>
);

function Apps() {
    const cards = launcherCards(useModules(), useModuleContext());
    return (
        <div className="grid grid-cols-1 @md:grid-cols-2">
            {cards.map((entry) => (
                <AppRow key={entry.id} entry={entry} />
            ))}
        </div>
    );
}

export const OLD_CARDS: Record<string, () => ReactNode> = {
    socios: () => (
        <Scroll>
            <SocioCards />
        </Scroll>
    ),
    apps: () => (
        <Scroll>
            <Apps />
        </Scroll>
    ),
    glance: () => (
        <Scroll>
            <div className="grid grid-cols-1 divide-y">
                <Slot name="home.widgets" props={{}} />
            </div>
        </Scroll>
    ),
    'recent-chats': () => (
        <Scroll>
            <div className="*:border-0 *:shadow-none">
                <RecentChats />
            </div>
        </Scroll>
    ),
};
