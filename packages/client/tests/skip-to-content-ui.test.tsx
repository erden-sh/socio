// @vitest-environment jsdom
import axe from 'axe-core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SkipToContent, WORKSPACE_CONTENT_ID } from '../src/shell/SkipToContent';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// CB-483: the workspace's first focus stop skips the sidebar and the header
// and moves focus, not just the scroll, to the view.

let root: Root;
let host: HTMLElement;
beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

// The AppShell's order: the link, the sidebar, the header, the view.
function renderShell({ target = true } = {}) {
    act(() =>
        root.render(
            <div>
                <SkipToContent />
                <nav aria-label="Sidebar">
                    <a href="/chats">Chats</a>
                    <a href="/spaces">Spaces</a>
                </nav>
                <header>
                    <button type="button">Toggle sidebar</button>
                </header>
                {target && (
                    <div id={WORKSPACE_CONTENT_ID} tabIndex={-1}>
                        <main>
                            <h1>Home</h1>
                            <button type="button">New chat</button>
                        </main>
                    </div>
                )}
            </div>,
        ),
    );
}

const link = () => host.querySelector<HTMLAnchorElement>('[data-slot="skip-to-content"]')!;
const tabbable = () =>
    [...host.querySelectorAll<HTMLElement>('a[href], button, [tabindex]')].filter((node) => node.tabIndex >= 0);

describe('SkipToContent', () => {
    it('is the first focus stop and names where it goes', () => {
        renderShell();
        expect(tabbable()[0]).toBe(link());
        expect(link().textContent).toBe('Skip to content');
        expect(link().getAttribute('href')).toBe(`#${WORKSPACE_CONTENT_ID}`);
    });

    it('moves focus to the view region, which stays out of the tab order', () => {
        renderShell();
        link().focus();
        expect(document.activeElement).toBe(link());
        const event = new MouseEvent('click', { bubbles: true, cancelable: true });
        act(() => void link().dispatchEvent(event));
        const target = document.getElementById(WORKSPACE_CONTENT_ID)!;
        expect(document.activeElement).toBe(target);
        // Focus moved by script: the router never sees a hash navigation.
        expect(event.defaultPrevented).toBe(true);
        expect(target.tabIndex).toBe(-1);
        expect(tabbable()).not.toContain(target);
    });

    it('leaves the link to the browser when there is no view to focus', () => {
        renderShell({ target: false });
        const event = new MouseEvent('click', { bubbles: true, cancelable: true });
        act(() => void link().dispatchEvent(event));
        expect(event.defaultPrevented).toBe(false);
    });

    it('is visually hidden until focused and left out of narrow layouts', () => {
        renderShell();
        const classes = link().className.split(/\s+/);
        expect(classes).toContain('sr-only');
        expect(classes).toContain('focus:not-sr-only');
        expect(classes).toContain('focus:[clip:auto]');
        expect(classes).toContain('focus:fixed');
        // Narrow layouts keep the sidebar in a closed drawer: nothing to skip.
        expect(classes).toContain('max-md:hidden');
    });

    it('passes axe', async () => {
        renderShell();
        const result = await axe.run(host, { rules: { 'color-contrast': { enabled: false } } });
        expect(result.violations.map((v) => v.id)).toEqual([]);
    });
});
