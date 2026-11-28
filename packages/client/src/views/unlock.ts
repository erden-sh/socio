/**
 * A screen of its own with the mascot, outside the shell: sign-in, the
 * shell's loading screen and AppError. Its paragraphs are small and gray,
 * the error line's too.
 */
export const unlock =
    'mx-auto my-[10vh] max-w-95 p-[25px] text-center [&_form]:flex [&_form]:flex-col [&_form]:gap-3 [&_h1]:text-[28px] [&_p]:text-[12px] [&_p]:text-[#999dab] dark:[&_p]:text-[#9da1af]';

/** An error line on an `unlock` screen. */
export const unlockError =
    'flex items-center justify-between gap-2.5 rounded-[8px] bg-[#faeee8] p-3 leading-[1.8] dark:bg-[#2b2623]';

/** Its main buttons (the accounts, Sign in, Continue), on the theme's primary (the Socio mint). */
export const primary =
    'border-primary bg-primary text-primary-foreground enabled:hover:bg-primary-hover enabled:active:bg-primary-hover';

/**
 * The sign-in screen's buttons, one size for all: a plain `<button>`
 * (style.css's base rule draws its outline, radius and hover), full width,
 * its icon and words a centered group. With `primary`, the filled one.
 */
export const choice = 'h-10 w-full justify-center gap-2 text-[14px] font-medium [&_svg]:size-4 [&_svg]:shrink-0';

/** Its column of account buttons, each a name with a role beside it. */
export const accounts =
    'my-4.5 flex flex-col gap-2.5 [&_button]:flex [&_button]:items-center [&_button]:justify-between [&_small]:text-[10px] [&_small]:opacity-70';
