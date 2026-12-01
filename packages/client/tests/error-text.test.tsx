import type { BackendModule, ReadCallback } from 'i18next';
// @vitest-environment jsdom
// What a failed request shows (i18n/error-text.ts, docs/I18N.md "Error
// codes"): the code's words from its feature's namespace (`errors.<feature>`)
// with the server's params where the reader's locale translates the code, the
// server's own English otherwise: when the namespace failed to load, when it
// lacks the key, and in en-US, which loads no error words at all.
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { createReactI18n, I18nextProvider } from '@socio/i18n/react';

import {
    errorText,
    errorTranslator,
    loadErrorNamespaces,
    retryFailedErrorNamespaces,
    useErrorText,
} from '../src/i18n/error-text';
import { RETRY_AFTER_MS, retryFailedNamespaces, trackLoadFailures } from '../src/i18n/on-demand';
import { api, ApiError } from '../src/lib/api';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const resources = {
    'en-US': {
        'errors.common': {
            draining: 'Socio is updating. Try again in a minute.',
            too_many_tries: 'Too many tries. Try again in a few minutes.',
        },
        'errors.issues': { blocker_not_found: 'There is no {{issue}}.', not_found: 'Issue not found.' },
    },
    'es-419': {
        'errors.common': {
            draining: 'Socio se está actualizando. Inténtalo en un minuto.',
            too_many_tries: 'Demasiados intentos. Inténtalo en unos minutos.',
        },
        'errors.issues': { blocker_not_found: 'No existe {{issue}}.', unknown_field: 'Campo desconocido: {{fields}}.' },
    },
};

const instance = (locale: string) =>
    createReactI18n({
        locale,
        resources: resources as never,
        namespaces: ['common', 'errors.common', 'errors.issues'],
    });

const translatorFor = (locale: string) => {
    const i18n = instance(locale);
    return errorTranslator(i18n, i18n.t);
};

const missing = new ApiError('There is no CB-12.', 404, 'issues.blocker_not_found', { issue: 'CB-12' });

it("translates a code the reader's locale has, with the server's params", () => {
    expect(errorText(missing, 'Could not save.', translatorFor('es-419'))).toBe('No existe CB-12.');
});

it("shows the server's English in en-US, and where a locale lacks the key", () => {
    expect(errorText(missing, 'Could not save.', translatorFor('en-US'))).toBe('There is no CB-12.');
    const gone = new ApiError('Issue not found.', 404, 'issues.not_found');
    expect(errorText(gone, 'Could not save.', translatorFor('es-419'))).toBe('Issue not found.');
    // A code this build doesn't know, from a newer server.
    const newer = new ApiError('Something new went wrong.', 409, 'pages.something_new');
    expect(errorText(newer, 'Could not save.', translatorFor('es-419'))).toBe('Something new went wrong.');
});

it('translates the codes from before by their ids, and the two exceptions by their keys', () => {
    const translator = translatorFor('es-419');
    expect(errorText(new ApiError('Socio is updating.', 503, 'draining'), '', translator)).toBe(
        'Socio se está actualizando. Inténtalo en un minuto.',
    );
    expect(errorText(new ApiError('Too many tries.', 429, 'too_many'), '', translator)).toBe(
        'Demasiados intentos. Inténtalo en unos minutos.',
    );
});

it('shows an error without a code as it is, and the fallback for anything else', () => {
    const translator = translatorFor('es-419');
    expect(errorText(new ApiError('Request failed (502).', 502), 'Could not save.', translator)).toBe(
        'Request failed (502).',
    );
    expect(errorText(new TypeError('Failed to fetch'), 'Could not save.', translator)).toBe('Failed to fetch');
    expect(errorText('nope', 'Could not save.', translator)).toBe('Could not save.');
});

it("shows the server's English when the client rejected the params, from the answer to the words", async () => {
    // Over 500 characters: readApiErrorBody drops the params, so a translation would miss {{fields}}.
    const fields = Array.from({ length: 60 }, (_, at) => `field_${at}`).join(', ');
    const english = `Unknown field: ${fields}.`;
    vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
            Response.json({ error: english, code: 'issues.unknown_field', params: { fields } }, { status: 400 }),
        ),
    );
    const failure = await api('/issues/1', 'PATCH', {}).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'issues.unknown_field', params: undefined, paramsRejected: true });
    expect(errorText(failure, 'Could not save.', translatorFor('es-419'))).toBe(english);
    // The same answer with params in shape is translated.
    vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
            Response.json(
                { error: 'Unknown field: owner.', code: 'issues.unknown_field', params: { fields: 'owner' } },
                { status: 400 },
            ),
        ),
    );
    const small = await api('/issues/1', 'PATCH', {}).catch((error: unknown) => error);
    expect(errorText(small, 'Could not save.', translatorFor('es-419'))).toBe('Campo desconocido: owner.');
});

let root: Root | undefined;
afterEach(() => {
    vi.unstubAllGlobals();
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = '';
});

function Toast({ error }: { error: unknown }) {
    const message = useErrorText(['issues']);
    return <p data-slot="toast">{message(error, 'Could not save.')}</p>;
}

it('words an error in the reader’s language from a component', () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    act(() =>
        root!.render(
            <I18nextProvider i18n={instance('es-419')}>
                <Toast error={missing} />
            </I18nextProvider>,
        ),
    );
    expect(container.textContent).toBe('No existe CB-12.');
});

it('maps a code to its feature’s namespace, and the codes from before to errors.common', () => {
    const translator = translatorFor('es-419');
    const lookups: string[] = [];
    const spy = {
        ...translator,
        lookup: (lng: string, ns: string, key: string) => (
            lookups.push(`${lng} ${ns}:${key}`),
            translator.lookup(lng, ns, key)
        ),
    };
    errorText(missing, '', spy);
    errorText(new ApiError('Socio is updating.', 503, 'draining'), '', spy);
    expect(lookups).toEqual(['es-419 errors.issues:blocker_not_found', 'es-419 errors.common:draining']);
});

it('never shows a key or an empty message: a translation that comes back so shows the English', () => {
    const translator = translatorFor('es-419');
    expect(errorText(missing, 'Could not save.', { ...translator, translate: () => '' })).toBe('There is no CB-12.');
    expect(errorText(missing, 'Could not save.', { ...translator, translate: (ns, key) => key })).toBe(
        'There is no CB-12.',
    );
    expect(errorText(missing, 'Could not save.', { ...translator, translate: (ns, key) => `${ns}:${key}` })).toBe(
        'There is no CB-12.',
    );
    // A code with a feature part no namespace could have, from a newer server.
    expect(errorText(new ApiError('Odd.', 400, 'Odd-Feature.x'), '', translator)).toBe('Odd.');
});

/**
 * A page instance as the browser's, with a backend that serves `served`
 * (by `<lng>/<ns>`) and fails everything else, recording what was asked.
 */
function browserInstance(locale: string, served: Record<string, object>, asked: string[]) {
    const backend: BackendModule = {
        type: 'backend',
        init: () => undefined,
        read: (lng: string, ns: string, done: ReadCallback) => {
            // The page's own words come as usual; only the error namespaces are recorded.
            if (!ns.startsWith('errors.')) {
                queueMicrotask(() => done(null, {}));
                return;
            }
            asked.push(`${lng}/${ns}`);
            const file = served[`${lng}/${ns}`];
            queueMicrotask(() =>
                file ? done(null, file as never) : done(new Error(`failed loading ${lng}/${ns}`), false),
            );
        },
    };
    return createReactI18n({
        locale,
        resources: { [locale]: { common: {} } } as never,
        namespaces: ['common'],
        backend,
    });
}

const flush = async () => {
    for (let i = 0; i < 5; i++) {
        await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
    }
};

function render(
    i18n: ReturnType<typeof instance>,
    error: unknown,
    features: Parameters<typeof useErrorText>[0] = [],
    strict = false,
) {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.body.appendChild(document.createElement('div'));
    const seen: unknown[] = [];
    function Shown() {
        const message = useErrorText(features);
        seen.push(message);
        return <p>{message(error, 'Could not save.')}</p>;
    }
    root = createRoot(container);
    const tree = (
        <I18nextProvider i18n={i18n}>
            <Shown />
        </I18nextProvider>
    );
    act(() => root!.render(strict ? <StrictMode>{tree}</StrictMode> : tree));
    return { container, seen };
}

it('loads only the namespaces asked for, in the reader’s language, and translates once they are in', async () => {
    const asked: string[] = [];
    const i18n = browserInstance('es-419', { 'es-419/errors.issues': resources['es-419']['errors.issues'] }, asked);
    const { container, seen } = render(i18n, missing, ['issues']);
    expect(container.textContent).toBe('There is no CB-12.');
    await flush();
    expect(container.textContent).toBe('No existe CB-12.');
    // Not en-US's words (the server's English is the source's), and nothing else.
    expect(asked).toEqual(['es-419/errors.issues']);
    // The same function on every render.
    expect(new Set(seen).size).toBe(1);
});

it('translates once the namespace is in under StrictMode, whose replayed effect waits for the same load', async () => {
    const asked: string[] = [];
    const i18n = browserInstance('es-419', { 'es-419/errors.issues': resources['es-419']['errors.issues'] }, asked);
    const { container } = render(i18n, missing, ['issues'], true);
    expect(container.textContent).toBe('There is no CB-12.');
    await flush();
    expect(asked).toEqual(['es-419/errors.issues']);
    expect(container.textContent).toBe('No existe CB-12.');
});

it('loads nothing for an en-US reader, and shows the server’s words', async () => {
    const asked: string[] = [];
    const i18n = browserInstance('en-US', {}, asked);
    const { container } = render(i18n, missing, ['issues', 'common']);
    await flush();
    expect(asked).toEqual([]);
    expect(container.textContent).toBe('There is no CB-12.');
});

it('shows the server’s English when the namespace fails to load', async () => {
    const asked: string[] = [];
    const i18n = browserInstance('es-419', {}, asked);
    const { container } = render(i18n, missing, ['issues']);
    await flush();
    expect(asked[0]).toBe('es-419/errors.issues');
    expect(container.textContent).toBe('There is no CB-12.');
    expect(container.textContent).not.toContain('blocker_not_found');
});

it('shows the server’s English when the loaded namespace lacks the key', async () => {
    const i18n = browserInstance('es-419', { 'es-419/errors.issues': { not_found: 'No se encontró.' } }, []);
    const { container } = render(i18n, missing, ['issues']);
    await flush();
    expect(i18n.getResource('es-419', 'errors.issues', 'not_found')).toBe('No se encontró.');
    expect(container.textContent).toBe('There is no CB-12.');
});

it('loads a namespace nobody asked for the first time a code misses it, and words it then', async () => {
    const asked: string[] = [];
    const i18n = browserInstance('es-419', { 'es-419/errors.issues': resources['es-419']['errors.issues'] }, asked);
    const { container } = render(i18n, missing);
    expect(container.textContent).toBe('There is no CB-12.');
    await flush();
    expect(asked).toEqual(['es-419/errors.issues']);
    expect(container.textContent).toBe('No existe CB-12.');
});

it('tries a failed error namespace again only after RETRY_AFTER_MS, and words the error then', async () => {
    const asked: string[] = [];
    const served: Record<string, object> = {};
    const i18n = browserInstance('es-419', served, asked);
    const failed: string[] = [];
    i18n.on('failedLoading', (lng: string, ns: string) => failed.push(`${lng}/${ns}`));
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    expect(await loadErrorNamespaces(i18n, ['errors.issues'])).toBe(true);
    // Recorded as a failed load, like the page's others (on-demand.tsx), and no words: English.
    expect(failed).toContain('es-419/errors.issues');
    const translator = errorTranslator(i18n, i18n.t);
    expect(errorText(missing, 'Could not save.', translator)).toBe('There is no CB-12.');
    // Not again at once: a component rendering an error doesn't loop on a failing file.
    expect(await loadErrorNamespaces(i18n, ['errors.issues'])).toBe(false);
    expect(asked).toEqual(['es-419/errors.issues']);
    // Later, the file is back: the next caller tries again, and the words show.
    served['es-419/errors.issues'] = resources['es-419']['errors.issues'];
    now += RETRY_AFTER_MS;
    expect(await loadErrorNamespaces(i18n, ['errors.issues'])).toBe(true);
    expect(asked).toEqual(['es-419/errors.issues', 'es-419/errors.issues']);
    expect(errorText(missing, 'Could not save.', errorTranslator(i18n, i18n.t))).toBe('No existe CB-12.');
});

/** A proxy of the instance, as each `useTranslation()` caller gets one. */
const proxyOf = (i18n: ReturnType<typeof instance>) =>
    new Proxy(i18n, { get: (target, name) => (name === '__original' ? target : Reflect.get(target, name)) });

it('remembers a failure per page instance, whichever proxy of it asked', async () => {
    const asked: string[] = [];
    const served: Record<string, object> = {};
    const i18n = browserInstance('es-419', served, asked);
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    expect(await loadErrorNamespaces(proxyOf(i18n), ['errors.issues'])).toBe(true);
    // Another component (a reopened dialog) asks through its own proxy: no new request yet.
    expect(await loadErrorNamespaces(proxyOf(i18n), ['errors.issues'])).toBe(false);
    served['es-419/errors.issues'] = resources['es-419']['errors.issues'];
    now += RETRY_AFTER_MS;
    expect(await loadErrorNamespaces(proxyOf(i18n), ['errors.issues'])).toBe(true);
    expect(asked).toEqual(['es-419/errors.issues', 'es-419/errors.issues']);
    expect(i18n.getResource('es-419', 'errors.issues', 'blocker_not_found')).toBe('No existe {{issue}}.');
});

it('words an error shown already when the next page’s retry brings its namespace, never fetching en-US’s', async () => {
    const asked: string[] = [];
    const served: Record<string, object> = {};
    const i18n = browserInstance('es-419', served, asked);
    trackLoadFailures(i18n);
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const { container } = render(i18n, missing, ['issues']);
    await flush();
    expect(container.textContent).toBe('There is no CB-12.');
    served['es-419/errors.issues'] = resources['es-419']['errors.issues'];
    now += RETRY_AFTER_MS;
    // What I18nRoot does on each page: the general retry leaves error namespaces alone.
    act(() => {
        retryFailedNamespaces(i18n);
        retryFailedErrorNamespaces(i18n);
    });
    await flush();
    expect(container.textContent).toBe('No existe CB-12.');
    expect(asked).toEqual(['es-419/errors.issues', 'es-419/errors.issues']);
});
