// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { chromium, type Browser, type Page } from 'playwright';
import { act, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { compile } from 'tailwindcss';
import { afterAll, beforeAll, expect, it } from 'vitest';

import {
    AlertDialog,
    AlertDialogContent,
    AlertDialogTitle,
} from '../../packages/client/src/components/ui/alert-dialog';
import { Card } from '../../packages/client/src/components/ui/card';
import { Checkbox } from '../../packages/client/src/components/ui/checkbox';
import { ClassicLook } from '../../packages/client/src/components/ui/classic';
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

// The classic look (the Socio palette) keeps what Socio drew before Erden UI:
// each part's real computed style and timing, in Chromium, from the client's
// own stylesheet (globals.css compiled with the classes the components render)
// and markup. Under Erden Glass, Erden UI's look and timing stay.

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

/** The parts, open, as the components render them (jsdom) under a palette. */
async function markup(classic: boolean) {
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
    const tree: ReactNode = (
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
            <Card id="card-responsive" className="md:shadow-none">
                Card
            </Card>
            <Checkbox id="checkbox-indeterminate" checked="indeterminate" />
            <Checkbox id="checkbox-checked" checked />
        </TooltipProvider>
    );
    await act(async () => app.render(<ClassicLook.Provider value={classic}>{tree}</ClassicLook.Provider>));
    const html = document.body.innerHTML;
    await act(async () => app.unmount());
    document.body.replaceChildren();
    return html;
}

let browser: Browser;
const pages: Record<string, Page> = {};

beforeAll(async () => {
    const html = { socio: await markup(true), 'erden-glass': await markup(false) };
    const candidates = [
        ...new Set(
            Object.values(html).flatMap((part) =>
                part.match(/class="([^"]*)"/g)!.flatMap((attr) => attr.slice(7, -1).split(/\s+/)),
            ),
        ),
    ];
    const css = await stylesheet(candidates);
    browser = await chromium.launch();
    for (const [theme, body] of Object.entries(html)) {
        pages[theme] = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        await pages[theme].setContent(
            `<!doctype html><html class="light" data-theme="${theme}"><head><style>${css}</style></head><body>${body}</body></html>`,
        );
    }
}, 60_000);

afterAll(async () => {
    await browser?.close();
});

/** The animation the part runs when it opens and when it closes, under a palette. */
async function timing(selector: string, theme: string) {
    return pages[theme].evaluate((selector) => {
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
    }, selector);
}

/** Computed style properties of an element, under a palette, at a width. */
async function computed(selector: string, theme: string, width: number, properties: string[]) {
    const page = pages[theme];
    await page.setViewportSize({ width, height: 900 });
    return page.evaluate(
        ({ selector, properties }) => {
            const style = getComputedStyle(document.querySelector(selector)!);
            return Object.fromEntries(properties.map((name) => [name, style.getPropertyValue(name)]));
        },
        { selector, properties },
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
    const vars = await pages.socio.evaluate(() => {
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

it("lets a page's responsive class override the classic one, above and below the breakpoint", async () => {
    // Before Erden UI, a Card's shadow-sm gave way to the page's md:shadow-none at md and up.
    const shadow = (width: number) => computed('#card-responsive', 'socio', width, ['box-shadow']);
    const SHADOW_SM = 'rgba(0, 0, 0, 0.1) 0px 1px 3px 0px';
    expect((await shadow(1440))['box-shadow']).not.toContain(SHADOW_SM);
    expect((await shadow(390))['box-shadow']).toContain(SHADOW_SM);
});

it('draws an indeterminate checkbox as Socio did: unchecked, with a check', async () => {
    const properties = ['background-color', 'border-top-color', 'color'];
    const look = await computed('#checkbox-indeterminate', 'socio', 1440, properties);
    const unchecked = await pages.socio.evaluate(() => {
        const probe = document.createElement('div');
        probe.className = 'border-input';
        document.body.append(probe);
        const border = getComputedStyle(probe).borderTopColor;
        probe.remove();
        return border;
    });
    expect(look['background-color']).toBe('rgba(0, 0, 0, 0)');
    expect(look['border-top-color']).toBe(unchecked);
    expect(look.color).not.toBe((await computed('#checkbox-checked', 'socio', 1440, ['color'])).color);
    const icon = await pages.socio.evaluate(
        () => document.querySelector('#checkbox-indeterminate svg')!.getAttribute('class') ?? '',
    );
    expect(icon).toContain('lucide-check');
    expect(icon).not.toContain('lucide-minus');
});

it("keeps Erden UI's indeterminate checkbox under Erden Glass", async () => {
    const look = await computed('#checkbox-indeterminate', 'erden-glass', 1440, ['background-color']);
    expect(look['background-color']).not.toBe('rgba(0, 0, 0, 0)');
    const icons = await pages['erden-glass'].evaluate(() =>
        [...document.querySelectorAll('#checkbox-indeterminate svg')].map((svg) => svg.getAttribute('class')),
    );
    expect(icons.join(' ')).toContain('lucide-minus');
});
