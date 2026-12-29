import { createContext, useContext, type RefObject } from 'react';

import type { RoomInvite } from '@socio/shared/rooms/rooms';

import type { ModuleEntry } from '../../modules/derive';

import type { HomeSections } from './assemble';

/** What a widget of the new Home reads, beside the shell. */
export interface HomeState {
    sections: HomeSections;
    /** Someone with nothing yet: the box comes with ideas under it. */
    hero: boolean;
    /** Every launcher entry this person may open (`launcherCards`). */
    cards: readonly ModuleEntry[];
    /** The ask box's words: a suggestion writes them too. */
    prompt: string;
    setPrompt: (value: string) => void;
    boxRef: RefObject<HTMLTextAreaElement | null>;
    invites: readonly RoomInvite[];
    reloadInvites: () => void;
}

export const HomeContext = createContext<HomeState | undefined>(undefined);

export function useHome() {
    const home = useContext(HomeContext);
    if (!home) {
        throw new Error('useHome outside the Home page');
    }
    return home;
}
