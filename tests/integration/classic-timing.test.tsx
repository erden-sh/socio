// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { chromium, type Browser, type Page } from 'playwright';
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { compile } from 'tailwindcss';
import { afterAll, beforeAll, expect, it } from 'vitest';

import {
    AlertDialog,
    AlertDialogContent,
    AlertDialogTitle,
} from '../../packages/client/src/components/ui/alert-dialog';
import { Dialog, DialogContent, DialogTitle } from '../../packages/client/src/components/ui/dialog';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '../../packages/client/src/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '../../packages/client/src/components/ui/popover';
import { Sheet, SheetContent, SheetTitle } from '../../packages/client/src/components/ui/sheet';
import { Sidebar, SidebarProvider, useSidebar } from '../../packages/client/src/components/ui/sidebar';
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '../../packages/client/src/components/ui/tooltip';

// The classic look (the Socio palette) keeps the motion Socio had before
// Erden UI: each animated part's real computed timing, in Chromium, from the
// client's own stylesheet (globals.css compiled with the classes the
// components render) and markup. Under Erden Glass, Erden UI's timing stays.

const root = resolve(import.meta.dirname, '../..');
const client = join(root, 'packages/client/src');

/** globals.css compiled for `candidates`, its imports read from the install. */
async function stylesheet(candidates: string[]) {
    const files: Record<string, string> = {
        tailwindcss: join(root, 'node_modules/tailwindcss/index.css'),
        'tw-animate-css': join(root, 'node_modules/tw-animate-css/dist/tw-animate.css'),
        '@erden-sh/ui/styles.css': join(root, 'node_modules/@erden-sh/ui/dist/styles.css'),
    };
    const compiler = await compile(readFileSync(join(client, 'globals.css'), 'utf8'), {
        base: client,
        loadStylesheet: async (id, base) => {
            const path = files[id] ?? resolve(base, id);
            return { path, base: dirname(path), content: readFileSync(path, 'utf8') };
        },
    });
    return compiler.build(candidates);
}

function OpenMobileSidebar() {
    const { setOpenMobile } = useSidebar();
    useEffect(() => setOpenMobile(true), [setOpenMobile]);
    return null;
}

/** The animated parts, open, as the components render them (jsdom). */
async function markup() {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    globalThis.ResizeObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
    } as unknown as typeof ResizeObserver;
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
    window.matchMedia = ((query: string) => ({
        matches: query.includes('max-width'),
        media: query,
        addEventListener() {},
        removeEventListener() {},
    })) as unknown as typeof window.matchMedia;
    const host = document.createElement('div');
    document.body.append(host);
    const app = createRoot(host);
    await act(async () =>
        app.render(
            <TooltipProvider>
                <SidebarProvider>
                    <Sidebar>Navigation</Sidebar>
                    <OpenMobileSidebar />
                </SidebarProvider>
                <Sheet open>
                    <SheetContent>
                        <SheetTitle>Sheet</SheetTitle>
                    </SheetContent>
                </Sheet>
                <Dialog open>
                    <DialogContent>
                        <DialogTitle>Dialog</DialogTitle>
                    </DialogContent>
                </Dialog>
                <AlertDialog open>
                    <AlertDialogContent>
                        <AlertDialogTitle>Alert</AlertDialogTitle>
                    </AlertDialogContent>
                </AlertDialog>
                <DropdownMenu open modal={false}>
                    <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <DropdownMenuItem>Item</DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
                <Popover open>
                    <PopoverTrigger>Popover</PopoverTrigger>
                    <PopoverContent>Popover</PopoverContent>
                </Popover>
                <Tooltip open>
                    <TooltipTrigger>Tip</TooltipTrigger>
                    <TooltipContent>Tip</TooltipContent>
                </Tooltip>
            </TooltipProvider>,
        ),
    );
    const html = document.body.innerHTML;
    await act(async () => app.unmount());
    host.remove();
    return html;
}

let browser: Browser;
let page: Page;

beforeAll(async () => {
    const html = await markup();
    const candidates = [...new Set(html.match(/class="([^"]*)"/g)!.flatMap((attr) => attr.slice(7, -1).split(/\s+/)))];
    const css = await stylesheet(candidates);
    browser = await chromium.launch();
    page = await browser.newPage();
    await page.setContent(
        `<!doctype html><html class="light"><head><style>${css}</style></head><body>${html}</body></html>`,
    );
}, 60_000);

afterAll(async () => {
    await browser?.close();
});

/** The animation the part runs when it opens and when it closes, under a palette. */
async function timing(selector: string, theme: string) {
    return page.evaluate(
        ({ selector, theme }) => {
            document.documentElement.dataset.theme = theme;
            const element = document.querySelector<HTMLElement>(selector);
            if (!element) {
                throw new Error(`No ${selector}`);
            }
            const read = (state: string) => {
                element.dataset.state = state;
                const style = getComputedStyle(element);
                return [style.animationName, style.animationDuration, style.animationTimingFunction].join(' ');
            };
            const result = { open: read('open'), closed: read('closed') };
            element.dataset.state = 'open';
            return result;
        },
        { selector, theme },
    );
}

const EASE_IN_OUT = 'cubic-bezier(0.4, 0, 0.2, 1)';

it.each([
    // The phone sidebar: the old Sidebar set 200 ms both ways over the sheet's own timing.
    ['[data-slot="sidebar"][data-mobile="true"]', `enter 0.2s ${EASE_IN_OUT}`, `exit 0.2s ${EASE_IN_OUT}`],
    ['[data-slot="sheet-content"]', `enter 0.5s ${EASE_IN_OUT}`, `exit 0.3s ${EASE_IN_OUT}`],
    ['[data-slot="sheet-overlay"]', 'enter 0.15s ease', 'exit 0.15s ease'],
    ['[data-slot="dialog-content"]', 'enter 0.2s ease', 'exit 0.2s ease'],
    ['[data-slot="dialog-overlay"]', 'enter 0.15s ease', 'exit 0.15s ease'],
    ['[data-slot="alert-dialog-content"]', 'enter 0.2s ease', 'exit 0.2s ease'],
    ['[data-slot="alert-dialog-overlay"]', 'enter 0.15s ease', 'exit 0.15s ease'],
    ['[data-slot="dropdown-menu-content"]', 'enter 0.15s ease', 'exit 0.15s ease'],
    ['[data-slot="popover-content"]', 'enter 0.15s ease', 'exit 0.15s ease'],
    ['[data-slot="tooltip-content"]', 'enter 0.15s ease', 'exit 0.15s ease'],
])('times %s as Socio did before Erden UI', async (selector, open, closed) => {
    expect(await timing(selector, 'socio')).toEqual({ open, closed });
});

it("keeps Erden UI's own timing under Erden Glass", async () => {
    expect(await timing('[data-slot="sidebar"][data-mobile="true"]', 'erden-glass')).toEqual({
        open: 'enter 0.2s cubic-bezier(0, 0, 0.2, 1)',
        closed: 'exit 0.15s cubic-bezier(0, 0, 0.2, 1)',
    });
    expect(await timing('[data-slot="dropdown-menu-content"]', 'erden-glass')).toEqual({
        open: 'enter 0.15s cubic-bezier(0, 0, 0.2, 1)',
        closed: 'exit 0.1s cubic-bezier(0, 0, 0.2, 1)',
    });
});

it('zooms and slides menus and tooltips by 95% and 8 px, as before', async () => {
    const vars = await page.evaluate(() => {
        document.documentElement.dataset.theme = 'socio';
        return ['dropdown-menu-content', 'tooltip-content'].map((slot) => {
            const element = document.querySelector<HTMLElement>(`[data-slot="${slot}"]`)!;
            element.dataset.state = 'open';
            const style = getComputedStyle(element);
            return [
                element.dataset.side,
                style.getPropertyValue('--tw-enter-scale'),
                style.getPropertyValue('--tw-enter-translate-y'),
            ];
        });
    });
    // A menu opens below its trigger and comes down; a tooltip opens above and comes up.
    expect(vars).toEqual([
        ['bottom', '.95', 'calc(2*0.25rem*-1)'],
        ['top', '.95', 'calc(2*0.25rem)'],
    ]);
});
