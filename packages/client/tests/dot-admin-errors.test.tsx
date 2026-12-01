// @vitest-environment jsdom
// A workspace refusal on the admins' socio page (docs/I18N.md, "Error codes"):
// in the reader's language where it translates the code, the server's
// English otherwise.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { toast } from 'sonner';

import type { DotAdminDetail } from '@socio/shared/dot-admin-types';

import { DotAdminDetailPage } from '../src/modules/dots/DotsAdminPage';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const DETAIL = {
    row: {
        dot: { id: 'd1', name: 'Bob', instructions: '', spaceId: 's1', spaceIds: ['s1'], createdAt: 1 },
        ownerName: null,
        conversations: 0,
        people: 0,
        lastActivityAt: null,
    },
    spaces: [{ id: 's1', name: 'Gamma' }],
    conversations: [],
    goals: { active: 0, total: 0 },
    filings: 0,
    activity: [],
    next: null,
    users: {},
} as unknown as DotAdminDetail;

const LAST = 'This is the last company socio; make another one first.';

let root: Root | undefined;
let host: HTMLElement;
let before: string;

beforeEach(() => {
    vi.mocked(toast.error).mockReset();
    before = getI18n().language;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) =>
        (init?.method ?? 'GET') === 'GET'
            ? Response.json(DETAIL)
            : Response.json({ error: LAST, code: 'workspace.last_company_socio' }, { status: 409 }),
    );
});

afterEach(async () => {
    act(() => root?.unmount());
    root = undefined;
    host?.remove();
    vi.unstubAllGlobals();
    await act(async () => void (await getI18n().changeLanguage(before)));
});

async function archive() {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () =>
        root!.render(
            <MemoryRouter>
                <DotAdminDetailPage dotId="d1" />
            </MemoryRouter>,
        ),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    const button = [...host.querySelectorAll('button')].find((item) => item.textContent === 'Archive');
    await act(async () => button!.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

it('words a coded refusal in the reader’s language', async () => {
    const i18n = getI18n();
    i18n.addResource('es-419', 'errors.workspace', 'last_company_socio', 'Es el último socio de la empresa.');
    await act(async () => void (await i18n.changeLanguage('es-419')));
    await archive();
    expect(toast.error).toHaveBeenCalledWith('Es el último socio de la empresa.');
});

it('shows the server’s English where the reader’s locale has no words for the code', async () => {
    await archive();
    expect(toast.error).toHaveBeenCalledWith(LAST);
});
