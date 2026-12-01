import type { ComponentProps, ComponentType, JSX, JSXElementConstructor } from 'react';
import { twMerge } from 'tailwind-merge';

/*
 * The classic Socio look over Erden UI's components (the default palette,
 * `socio`). Erden UI's primitives differ from the ones Socio drew before it in
 * small ways: focus outlines instead of rings, a lighter card shadow, other
 * transition and animation timings. Under the Socio palette each component
 * gets back the classes it had, as `classic:` utilities (globals.css): they
 * apply only while <html data-theme> is `socio` (or unset), so the other
 * palettes keep Erden UI's look and a palette change needs no re-render.
 *
 * A class the caller passes still wins: a classic class the caller's
 * className overrides (the same utility group, as tailwind-merge sees it) is
 * left out, as the old component's own class was.
 */

const PREFIX = 'classic:';
const strip = (token: string) => token.slice(PREFIX.length);

/** The `classic:` tokens that still apply next to the caller's `className`. */
export function classicClasses(tokens: string, className?: string | null): string {
    const list = tokens.split(/\s+/).filter(Boolean);
    const kept = new Set(twMerge(list.map(strip).join(' '), className ?? '').split(' '));
    return list.filter((token) => kept.has(strip(token))).join(' ');
}

/** `className` with the classic tokens before it (the caller's classes last). */
export function withClassicClassName(tokens: string, className?: string | null): string {
    const classic = classicClasses(tokens, className);
    return className ? `${classic} ${className}` : classic;
}

// oxlint-disable-next-line typescript/no-explicit-any -- the same bound as React's ComponentProps
type AnyComponent = keyof JSX.IntrinsicElements | JSXElementConstructor<any>;

/** The same component, with its classic tokens (fixed, or by props, e.g. a variant). */
export function withClassic<C extends AnyComponent>(
    Component: C,
    tokens: string | ((props: ComponentProps<C>) => string),
    name?: string,
): C {
    const Inner = Component as unknown as ComponentType<ComponentProps<C> & { className?: string }>;
    function Classic(props: ComponentProps<C> & { className?: string }) {
        const list = typeof tokens === 'function' ? tokens(props) : tokens;
        return <Inner {...props} className={withClassicClassName(list, props.className)} />;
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
 * transition duration, or tw-animate-css's default); under reduced motion the
 * old transitions and animations still ran.
 */

/** The old focus ring of buttons and fields (no outline: its width, offset and color as the browser and base styles left them). */
export const FOCUS_RING =
    'classic:focus-visible:outline-none classic:focus-visible:[outline-width:revert-layer] classic:focus-visible:[outline-offset:revert-layer] classic:focus-visible:[outline-color:revert-layer] classic:focus-visible:border-ring classic:focus-visible:ring-[3px] classic:focus-visible:ring-ring/50';

/** The old ring of an invalid field. */
export const INVALID_RING = 'classic:aria-invalid:ring-destructive/20 classic:dark:aria-invalid:ring-destructive/40';

/** A field's old transition (inputs, textareas, select triggers). */
export const FIELD_TRANSITION =
    'classic:transition-[color,box-shadow] classic:ease-(--default-transition-timing-function) classic:motion-reduce:transition-[color,box-shadow]';

/** Popovers, menus, tooltips and select lists: the old 8 px slide and 95% zoom, at the default speed. */
export const POPUP_ANIMATION =
    'classic:data-[side=bottom]:slide-in-from-top-2 classic:data-[side=left]:slide-in-from-right-2 classic:data-[side=right]:slide-in-from-left-2 classic:data-[side=top]:slide-in-from-bottom-2 classic:data-[state=closed]:zoom-out-95 classic:data-[state=open]:zoom-in-95 classic:[--tw-animation-duration:initial] classic:data-[state=closed]:[--tw-animation-duration:initial] classic:ease-[ease] classic:motion-reduce:data-[state=closed]:animate-out classic:motion-reduce:data-[state=open]:animate-in';

/** Dialogs: rounded-lg, no height cap, 200 ms. */
export const DIALOG_FRAME =
    'classic:max-h-none classic:rounded-lg classic:duration-200 classic:[--tw-animation-duration:initial] classic:data-[state=closed]:[--tw-animation-duration:initial] classic:ease-[ease] classic:motion-reduce:data-[state=closed]:animate-out classic:motion-reduce:data-[state=open]:animate-in';

/** A dialog's content also scrolled with the page, not inside itself. */
export const DIALOG_CONTENT = `${DIALOG_FRAME} classic:overflow-y-visible`;
