// @vitest-environment jsdom
// socio-95 wave D1: the Social strategy planner's page says its words through
// the `planner` namespace. en-US reads as the page always did, byte for byte;
// a locale that lacks a key shows en-US's words, never a raw key; values
// (handles, tags) are shown as they are. Locale text here is placeholders,
// never a translation.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n } from 'react-i18next';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { App } from '../src/plugins/planner/App';
import type { PlannerState } from '../src/plugins/planner/types';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no layout: the week grid scrolls to the current time on mount.
Element.prototype.scrollIntoView ??= () => {};

const TRICKY = 'A<b & *c_d*';
// 2026-12-22 15:00 UTC, a Tuesday morning in New York.
const NOW = Date.UTC(2026, 11, 22, 15, 0);

const state = (): PlannerState => ({
    now: NOW,
    voice: { notes: '' },
    posts: [
        {
            id: 'p1',
            status: 'draft',
            account: 'acme',
            plannedAt: NOW,
            topic: '',
            notes: '',
            parts: [{ text: 'Hello from Ada' }],
        },
    ],
    replies: [
        {
            id: 'r1',
            sourceUrl: 'https://x.example/status/1',
            sourceId: '1',
            author: TRICKY,
            excerpt: '',
            why: '',
            draft: '',
            status: 'todo',
        },
    ],
});

let root: Root | undefined;
let host: HTMLElement;
let before: string;

beforeEach(() => {
    before = getI18n().language;
});

afterEach(async () => {
    act(() => root?.unmount());
    root = undefined;
    host?.remove();
    history.replaceState(null, '', '/');
    const i18n = getI18n();
    i18n.removeResourceBundle('es-419', 'planner');
    await act(async () => void (await i18n.changeLanguage(before)));
});

async function render(view?: string) {
    history.replaceState(null, '', view ? `/?view=${view}` : '/');
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root!.render(<App initial={state()} />));
}

const label = (name: string) => host.querySelector(`[aria-label="${name}"]`);
const text = () => host.textContent ?? '';

it('shows the week in en-US’s words, as the page always did', async () => {
    await render();
    expect(text()).toContain('PLANNER');
    expect(text()).toContain('Today');
    expect(text()).toContain(
        'Times are America/New_York. Drag a post between days or onto a time. Click an empty slot to draft one.',
    );
    expect(label('Previous week')).not.toBeNull();
    expect(label('Next week')).not.toBeNull();
    expect(label('Planner views')!.textContent).toBe('WeekMonthAgendaGridReplies');
    expect(label('Product tag')).not.toBeNull();
    expect(label('Badge style')!.textContent).toBe('ColorMarker');
});

it('shows a reply’s handle as it is, in plain text, and the statuses in en-US', async () => {
    await render('replies');
    const draft = host.querySelector('textarea[aria-label^="Draft reply to"]')!;
    expect(draft.getAttribute('aria-label')).toBe(`Draft reply to @${TRICKY}`);
    expect(text()).toContain('No excerpt saved for this post.');
    expect(text()).toContain('No note on why it matters yet.');
    expect(label('Reply status')!.textContent).toBe('To doRepliedSkip Open in X');
    // React escapes the handle for the page once; nothing escapes it twice.
    expect(host.querySelector('[data-slot="card-title"]')!.innerHTML).toBe('@A&lt;b &amp; *c_d*');
});

it('says the page in the reader’s language, and en-US’s words where it lacks a key', async () => {
    const i18n = getI18n();
    // es-419 has words for two keys only (placeholders).
    i18n.addResourceBundle('es-419', 'planner', { nav: { today: '{es-419 today}' }, eyebrow: '{es-419 eyebrow}' });
    await act(async () => void (await i18n.changeLanguage('es-419')));
    await render();
    expect(text()).toContain('{es-419 today}');
    expect(text()).toContain('{es-419 eyebrow}');
    // No es-419 key: en-US's words, never a raw key.
    expect(label('Previous week')).not.toBeNull();
    expect(text()).not.toContain('planner:');
    expect(text()).not.toContain('nav.');
});
