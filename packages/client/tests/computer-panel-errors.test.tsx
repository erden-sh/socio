// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n } from 'react-i18next';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../src/lib/api', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../src/lib/api')>()),
    api: vi.fn(),
}));
import type { Dictionary } from '@socio/i18n/keys';
import { pseudoDictionary } from '@socio/i18n/pseudo';
import type { ComputerStatus } from '@socio/shared/computers/computer-types';
import { setActiveLocale } from '@socio/shared/locale';
import type { Dot } from '@socio/shared/types';

import { api, ApiError } from '../src/lib/api';
import { ComputerPanel } from '../src/modules/computers/ComputerPanel';

// A failed start on a socio's Computer panel (CB-644): the cause in plain
// words, from the error's code, instead of "Computer service returned HTTP
// 503". In en-US the server's own English; in a translated locale the
// code's words from `errors.computers`.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const IMAGE_MISSING =
    'This computer can’t start: its image isn’t on the server. An admin needs to fix the computer image.';
const NOT_AVAILABLE = 'The computer service isn’t available right now.';

const locales = join(import.meta.dirname, '../../i18n/locales/en-US');
const read = (ns: string) => JSON.parse(readFileSync(join(locales, `${ns}.json`), 'utf8')) as Dictionary;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    vi.mocked(api).mockReset();
});
afterEach(async () => {
    act(() => root.unmount());
    host.remove();
    setActiveLocale('en-US');
    await getI18n().changeLanguage('en-US');
});

const dot = { id: 'dot-1', name: 'Ada' } as Dot;
const stopped: ComputerStatus = {
    configured: true,
    state: 'stopped',
    permissions: { enabled: true, browser: true, files: true, shell: true },
    audit: [],
};
const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

/** The panel over a stopped computer whose start fails with `failure`. */
async function startFails(failure: Error) {
    vi.mocked(api).mockImplementation(async (path, method) => {
        if (method === 'POST' && String(path).endsWith('/start')) {
            throw failure;
        }
        return stopped;
    });
    act(() => root.render(<ComputerPanel dot={dot} />));
    await flush();
    const start = [...host.querySelectorAll('button')].find(
        (button) => button.textContent === getI18n().t('computers:settings.start'),
    )!;
    expect(start).toBeDefined();
    await act(async () => start.click());
    await flush();
    return [...host.querySelectorAll('[role="alert"]')].map((line) => line.textContent);
}

it('says a missing computer image plainly, never the bare HTTP status', async () => {
    const alerts = await startFails(new ApiError(IMAGE_MISSING, 400, 'computers.image_missing'));
    expect(alerts).toEqual([IMAGE_MISSING]);
    expect(host.textContent).not.toMatch(/HTTP 503/);
});

it('says a computer service that is down plainly', async () => {
    const alerts = await startFails(new ApiError(NOT_AVAILABLE, 400, 'computers.service_not_available'));
    expect(alerts).toEqual([NOT_AVAILABLE]);
});

it("words the cause from its code in the reader's language", async () => {
    const i18n = getI18n();
    for (const ns of ['computers', 'errors.computers', 'errors.common']) {
        i18n.addResourceBundle('en-XA', ns, pseudoDictionary(read(ns)), true, true);
    }
    setActiveLocale('en-XA');
    await act(() => i18n.changeLanguage('en-XA'));
    const words = pseudoDictionary(read('errors.computers')) as Record<string, string>;
    expect(words.image_missing).not.toBe(IMAGE_MISSING);

    const alerts = await startFails(new ApiError(IMAGE_MISSING, 400, 'computers.image_missing'));
    expect(alerts).toEqual([words.image_missing]);
});
