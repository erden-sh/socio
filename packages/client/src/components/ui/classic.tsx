import {
    createContext,
    useContext,
    type ComponentProps,
    type ComponentType,
    type JSX,
    type JSXElementConstructor,
} from 'react';

import { cn } from '@/lib/utils';

/*
 * The classic Socio look over Erden UI's components (the default palette,
 * `socio`). Erden UI's primitives differ from the ones Socio drew before it in
 * small ways: focus outlines instead of rings, a lighter card shadow, other
 * transition and animation timings. Under the Socio palette each component
 * gets back the classes it had: its classic tokens go before the caller's
 * className, and Erden UI's own `cn` drops each of its classes a token
 * replaces. The caller's classes come last and win, as they did over the old
 * component's: a responsive or stateful override (`md:shadow-none`) sorts after
 * the base class in the stylesheet, as before. Other palettes get Erden UI's
 * classes untouched.
 */

/** Whether the classic look applies: the Socio palette, as ThemeProvider says (the default, so also outside one). */
export const ClassicLook = createContext(true);

/** Whether this subtree draws the classic look. */
export const useClassicLook = () => useContext(ClassicLook);

// oxlint-disable-next-line typescript/no-explicit-any -- the same bound as React's ComponentProps
type AnyComponent = keyof JSX.IntrinsicElements | JSXElementConstructor<any>;

/** The same component, with its classic tokens (fixed, or by props, e.g. a variant) under the Socio palette. */
export function withClassic<C extends AnyComponent>(
    Component: C,
    tokens: string | ((props: ComponentProps<C>) => string),
    name?: string,
): C {
    const Inner = Component as unknown as ComponentType<ComponentProps<C> & { className?: string }>;
    function Classic(props: ComponentProps<C> & { className?: string }) {
        const classic = useClassicLook();
        if (!classic) {
            return <Inner {...props} />;
        }
        const list = typeof tokens === 'function' ? tokens(props) : tokens;
        return <Inner {...props} className={cn(list, props.className)} />;
    }
    Classic.displayName = name ?? (typeof Component === 'function' ? Component.name : String(Component));
    return Classic as unknown as C;
}

/*
 * Tokens shared by several components. Each list is the old component's
 * classes that Erden UI changed, plus what undoes Erden UI's additions:
 * an `ease-` token replaces its `ease-out` (the default curve where a
 * transition ran, `ease` where only an animation did) and
 * `[--tw-animation-duration:initial]` drops its animation lengths (back to the
 * transition duration, or tw-animate-css's default). Under reduced motion
 * style.css turns every animation and transition off, as it did before.
 */

/** The old focus ring of buttons and fields (no outline: its width, offset and color as the browser and base styles left them). */
export const FOCUS_RING =
    'focus-visible:outline-none focus-visible:outline-[length:revert-layer] focus-visible:outline-offset-[revert-layer] focus-visible:outline-[color:revert-layer] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50';

/** The old ring of an invalid field. */
export const INVALID_RING = 'aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40';

/** A field's old transition (inputs, textareas, select triggers). */
export const FIELD_TRANSITION = 'transition-[color,box-shadow] ease-(--default-transition-timing-function)';

/** Popovers, menus, tooltips and select lists: the old 8 px slide and 95% zoom, at the default speed. */
export const POPUP_ANIMATION =
    'data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 [--tw-animation-duration:initial] data-[state=closed]:[--tw-animation-duration:initial] ease-[ease]';

/** Dialogs: rounded-lg, no height cap, 200 ms. */
export const DIALOG_FRAME =
    'max-h-none rounded-lg duration-200 [--tw-animation-duration:initial] data-[state=closed]:[--tw-animation-duration:initial] ease-[ease]';

/** A dialog's content also scrolled with the page, not inside itself. */
export const DIALOG_CONTENT = `${DIALOG_FRAME} overflow-y-visible`;
