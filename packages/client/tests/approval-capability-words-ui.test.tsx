// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';

import { createReactI18n, I18nextProvider } from '@socio/i18n/react';
import type { ApprovalView } from '@socio/shared/approvals';

import { useAsksTo } from '../src/modules/approvals/ApprovalBar';
import { useCapabilityWords } from '../src/modules/approvals/capability-words';
import { APPROVAL_CARD_NAMESPACES } from '../src/modules/approvals/card-namespaces';

// What a socio asks to do, said by the capability's id (approvals.capabilities): the request's
// bar and card, and the Approvals page's policies, in the reader's language; en-US where a locale
// lacks the words; the server's label for an id with none (a plugin's, or a newer server's).

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const en = (ns: string) =>
    JSON.parse(readFileSync(join(import.meta.dirname, `../../i18n/locales/en-US/${ns}.json`), 'utf8')) as object;

/** es-419 for the test only: placeholders, never real Spanish (translations come from the app). */
const ES = {
    'approvals.card': { bar: { asks: '[es-419] {{socio}} / {{capability}}' } },
    'approvals.capabilities': { 'data-create-dataset': '[es-419] data-create-dataset' },
};

const view = (capability: string, capabilityLabel: string) =>
    ({ dotName: 'Ada', capability, capabilityLabel }) as Pick<
        ApprovalView,
        'dotName' | 'capability' | 'capabilityLabel'
    >;

/** The hooks' functions, rendered under an instance in `locale`. */
function hooks(locale: string) {
    const namespaces = ['approvals.card', 'approvals.capabilities'];
    const i18n = createReactI18n({
        locale,
        resources: {
            'en-US': Object.fromEntries(namespaces.map((ns) => [ns, en(ns)])),
            ...(locale === 'en-US' ? {} : { [locale]: ES }),
        } as never,
        namespaces,
    });
    let got!: { asksTo: ReturnType<typeof useAsksTo>; words: ReturnType<typeof useCapabilityWords> };
    function Probe() {
        got = { asksTo: useAsksTo(), words: useCapabilityWords() };
        return null;
    }
    const root = createRoot(document.createElement('div'));
    act(() =>
        root.render(
            <I18nextProvider i18n={i18n}>
                <Probe />
            </I18nextProvider>,
        ),
    );
    act(() => root.unmount());
    return got;
}

it('loads the capabilities’ words with the card’s', () => {
    expect(APPROVAL_CARD_NAMESPACES).toContain('approvals.capabilities');
});

it('says en-US as the server’s label said it, byte for byte', () => {
    const { asksTo, words } = hooks('en-US');
    expect(asksTo(view('data.create_dataset', 'Create datasets'))).toBe('Ada asks to create datasets');
    expect(asksTo(view('space.create', 'Create a Space'))).toBe('Ada asks to create a Space');
    expect(asksTo(view('external.mcp', 'External MCP tools'))).toBe('Ada asks to external MCP tools');
    expect(words.title('data.create_dataset', 'Create datasets')).toBe('Create datasets');
    expect(words.title('app_access_write', 'Let a socio change an app’s data for you')).toBe(
        'Let a socio change an app’s data for you',
    );
});

it('says a capability in the reader’s language, and in en-US where the locale lacks its words', () => {
    const { asksTo, words } = hooks('es-419');
    expect(asksTo(view('data.create_dataset', 'Create datasets'))).toBe('[es-419] Ada / [es-419] data-create-dataset');
    expect(words.title('data.create_dataset', 'Create datasets')).toBe('[es-419] data-create-dataset');
    // es-419 lacks it: en-US's words, never a raw key.
    expect(words.phrase('schedule.create', 'Create a schedule')).toBe('create a schedule');
    expect(words.title('schedule.create', 'Create a schedule')).toBe('Create a schedule');
});

it('says the server’s label for a capability with no words, a plugin’s or a newer server’s', () => {
    for (const locale of ['en-US', 'es-419']) {
        const { asksTo, words } = hooks(locale);
        expect(words.phrase('plugin.use_github', 'Use GitHub')).toBe('use GitHub');
        expect(words.title('plugin.use_github', 'Use GitHub')).toBe('Use GitHub');
        expect(asksTo(view('plugin.use_github', 'Use GitHub'))).toContain('use GitHub');
        expect(asksTo(view('plugin.use_github', 'Use GitHub'))).not.toContain('approvals.capabilities');
    }
});
