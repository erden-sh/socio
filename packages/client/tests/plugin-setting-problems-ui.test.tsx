// @vitest-environment jsdom
// socio-95: a setting's error on its plugin's page is said by its code
// (plugins.config), in the reader's language; a locale that lacks a key
// shows en-US's, which is the check's English byte for byte. A save the
// server refuses (`plugins.setting_invalid`) says its `reason` the same way,
// and a reason this build doesn't know keeps the server's English. Locale
// text here is placeholders, never a translation.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n } from 'react-i18next';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ApiError } from '../src/lib/api';
import type { InstalledRow } from '../src/modules/plugins/plugin-rows';
import { PluginSettingsForm } from '../src/modules/plugins/PluginSettingsForm';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const TRICKY = 'A<b & *c_d*';

const plugin = (patch: Partial<InstalledRow> = {}): InstalledRow => ({
    id: 'typed',
    name: 'Typed',
    description: 'Typed settings.',
    author: 'Example Co',
    version: '1.0.0',
    permissions: [],
    icon: '',
    enabled: true,
    display: 'embed',
    replicas: 1,
    running: 1,
    state: 'running',
    origin: 'https://typed.apps.example',
    mode: 'bundled',
    // A saved MODE that is no longer a choice, and an unset required NAME: both show at once.
    config: { MODE: 'gone' },
    configFields: {
        MODE: { description: 'How.', type: 'enum', options: [TRICKY, 'two'] },
        NAME: { description: 'Name.', required: true },
        LIMIT: { description: 'Rows.' },
    },
    ...patch,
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
    const i18n = getI18n();
    for (const ns of ['plugins.config', 'errors.plugins']) {
        i18n.removeResourceBundle('es-419', ns);
    }
    await act(async () => void (await i18n.changeLanguage(before)));
});

async function render(onSave: (config: Record<string, string>) => Promise<void> = async () => {}) {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root!.render(<PluginSettingsForm plugin={plugin()} onSave={onSave} />));
}

const error = (key: string) =>
    host.querySelector(`[data-key="${key}"] [data-slot="plugin-setting-error"]`)?.textContent ?? null;

const type = (input: HTMLInputElement, value: string) =>
    act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });

/** Types `value` into LIMIT and leaves it, which saves it; resolves once the save's (new) error shows. */
async function saveLimit(value: string) {
    const shown = saveError();
    const input = host.querySelector<HTMLInputElement>('[data-key="LIMIT"] input')!;
    type(input, value);
    await act(async () => input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    for (let tick = 0; tick < 50 && saveError() === shown; tick++) {
        await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
    }
    return saveError();
}

const saveError = () =>
    [...host.querySelectorAll('[role="alert"]')].find((node) => !node.closest('[data-slot="plugin-setting"]'))
        ?.textContent ?? null;

it('shows en-US’s words, which are the check’s English, with values as they are', async () => {
    await render();
    expect(error('MODE')).toBe(`Choose one of: ${TRICKY}, two.`);
    expect(error('NAME')).toBe('This setting is required.');
    // Plain text: React escapes it for the page, nothing escapes it twice.
    expect(host.querySelector('[data-key="MODE"] [data-slot="plugin-setting-error"]')!.innerHTML).toBe(
        'Choose one of: A&lt;b &amp; *c_d*, two.',
    );
});

it('says each problem in the reader’s language, and en-US’s words where it lacks a key', async () => {
    const i18n = getI18n();
    // es-419 has words for `required` only (placeholders).
    i18n.addResourceBundle('es-419', 'plugins.config', { required: '{es-419 required}' });
    await act(async () => void (await i18n.changeLanguage('es-419')));
    await render();
    expect(error('NAME')).toBe('{es-419 required}');
    // No es-419 key: en-US's words, never a raw key.
    expect(error('MODE')).toBe(`Choose one of: ${TRICKY}, two.`);
});

it('says a refused save’s reason in the reader’s language, and the server’s English for a reason it doesn’t know', async () => {
    const i18n = getI18n();
    i18n.addResourceBundle('es-419', 'plugins.config', { 'out-of-range': '{es-419 {{min}}..{{max}}}' });
    i18n.addResourceBundle('es-419', 'errors.plugins', { setting_invalid: '{es-419 {{key}} / {{problem}}}' });
    await act(async () => void (await i18n.changeLanguage('es-419')));
    let reason = 'out-of-range';
    await render(async () => {
        throw new ApiError('LIMIT: Use a number from 1 to 5.', 400, 'plugins.setting_invalid', {
            key: 'LIMIT',
            problem: 'Use a number from 1 to 5.',
            reason,
            min: 1,
            max: 5,
        });
    });
    expect(await saveLimit('9')).toBe('{es-419 LIMIT / {es-419 1..5}}');
    // A newer server's reason: the layout is translated, the reason stays the server's English.
    reason = 'newer-reason';
    expect(await saveLimit('10')).toBe('{es-419 LIMIT / Use a number from 1 to 5.}');
});

it('shows the server’s English, byte for byte, in en-US', async () => {
    await render(async () => {
        throw new ApiError(`LIMIT: Choose one of: ${TRICKY}, two.`, 400, 'plugins.setting_invalid', {
            key: 'LIMIT',
            problem: `Choose one of: ${TRICKY}, two.`,
            reason: 'not-a-choice',
            options: `${TRICKY}, two`,
        });
    });
    expect(await saveLimit('9')).toBe(`LIMIT: Choose one of: ${TRICKY}, two.`);
});

it('keeps saved settings waiting to apply when the language changes', async () => {
    const onApply = vi.fn(async () => {});
    const onSave = vi.fn(async () => ({ applyInMs: 60_000 }));
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root!.render(<PluginSettingsForm plugin={plugin()} onSave={onSave} onApply={onApply} />));
    const input = host.querySelector<HTMLInputElement>('[data-key="LIMIT"] input')!;
    type(input, '7');
    await act(async () => input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    for (let tick = 0; tick < 50 && !host.querySelector('[data-slot="apply-status"][data-status="pending"]'); tick++) {
        await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
    }
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-slot="apply-status"]')?.getAttribute('data-status')).toBe('pending');
    // A language change re-renders with new words, and leaves the save's wait alone.
    await act(async () => void (await getI18n().changeLanguage('es-419')));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(onApply).not.toHaveBeenCalled();
    expect(host.querySelector('[data-slot="apply-status"]')?.getAttribute('data-status')).toBe('pending');
});

vi.setConfig({ testTimeout: 20_000 });
