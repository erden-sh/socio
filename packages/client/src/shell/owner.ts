import { forgetOnSignOut } from './auth-channel';

/**
 * Whose cookie a request made now carries, kept outside any page so it holds whether the
 * page that began a write is mounted or not. The shell sets the person when it learns who
 * is signed in; the epoch advances on every sign-out and every change of person. A write
 * captures the epoch (and the person it is for) when it is made, and checks both right
 * before it sends and again before it applies its answer: one that no longer matches is
 * dropped, so a person's work is never sent, or its answer applied, as another.
 */
let person: string | undefined;
let epoch = 0;
const listeners = new Set<() => void>();

const advance = () => {
    epoch++;
    for (const listener of listeners) {
        listener();
    }
};

/** The shell's: who is signed in now (undefined when no one is). A different person ends every write begun before. */
export function setOwner(id: string | undefined) {
    if (id !== person) {
        person = id;
        advance();
    }
}

/** The epoch now; changes whenever the person does, or on sign-out. */
export const ownerEpoch = () => epoch;
/** Whether `id` is the person signed in now. */
export const isOwner = (id: string | undefined) => id === person;
/** Calls `listener` when the epoch advances; returns the unsubscribe. */
export function onOwnerChange(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
}

forgetOnSignOut(() => {
    person = undefined;
    advance();
});
