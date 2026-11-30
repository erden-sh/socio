// @vitest-environment jsdom
// What a failed request shows (i18n/error-text.ts, docs/I18N.md "Error
// codes"): `errors:<code>` with the server's params where the reader's locale
// translates the code, the server's own English otherwise.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { createReactI18n, I18nextProvider } from '@socio/i18n/react';

import { errorText, useErrorText } from '../src/i18n/error-text';
import { api, ApiError } from '../src/lib/api';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const resources = {
    'en-US': {
        errors: {
            draining: 'Socio is updating. Try again in a minute.',
            too_many_tries: 'Too many tries. Try again in a few minutes.',
            issues: { blocker_not_found: 'There is no {{issue}}.', not_found: 'Issue not found.' },
        },
    },
    'es-419': {
        errors: {
            draining: 'Socio se está actualizando. Inténtalo en un minuto.',
            too_many_tries: 'Demasiados intentos. Inténtalo en unos minutos.',
            issues: { blocker_not_found: 'No existe {{issue}}.', unknown_field: 'Campo desconocido: {{fields}}.' },
        },
    },
};

const instance = (locale: string) =>
    createReactI18n({ locale, resources: resources as never, namespaces: ['common', 'errors'] });

const translatorFor = (locale: string) => {
    const i18n = instance(locale);
    const t = i18n.getFixedT(null, 'errors') as unknown as (key: string, options: object) => string;
    return {
        languages: i18n.languages,
        lookup: (lng: string, key: string) => i18n.getResource(lng, 'errors', key),
        translate: (key: string, params: object) => t(key, params),
    };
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
    const message = useErrorText();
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
