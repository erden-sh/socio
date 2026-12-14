import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import type { ApprovalView } from '@socio/shared/approvals';
import { CAPABILITY_WORDS } from '@socio/shared/approvals-view';

import {
    type ApprovalContext,
    approvalBarView,
    approvalCardView,
    asksTo,
    capabilityWords,
} from '../../src/chat/approval-card';
import { APP_NAMESPACES, BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { say, type Translate } from '../../src/i18n/words';
import { inboxApprovals } from '../../src/shell/approvals';

// What a socio asks to do, said by the capability's id with the web's words
// (`approvals.capabilities`), on the card, the bar, the Inbox's rows and the Approvals list; the
// server's label only for an id with no words (a plugin's, or a newer server's).

const translate = (locale: string, bundled = BUNDLED): Translate => {
    const { i18n } = createAppI18n(locale, bundled);
    return (key, options) => i18n.t(key, options as never) as unknown as string;
};
const en = translate('en-US');

const view = (capability: string, capabilityLabel: string): ApprovalView =>
    ({
        id: 'a',
        dotId: 'd1',
        dotName: 'Sebas',
        capability,
        capabilityLabel,
        summary: 'Create dataset “w4”',
        details: [],
        status: 'pending',
        createdAt: 1,
        expiresAt: 2,
    }) as unknown as ApprovalView;

describe('a capability’s words', () => {
    it('bundles the web’s namespace, which has the words the app names', () => {
        expect(APP_NAMESPACES).toContain(CAPABILITY_WORDS);
        const words = BUNDLED['en-US']?.[CAPABILITY_WORDS];
        expect(words?.['data-create-dataset']).toBe('create datasets');
        // The web says them through the same key (packages/client's useCapabilityWords).
        const web = readFileSync(
            join(import.meta.dirname, '../../../../packages/client/src/modules/approvals/capability-words.ts'),
            'utf8',
        );
        expect(web).toContain('capabilityWordsKey(id)');
    });

    it('says a known capability by its key, in en-US as the server’s label said it', () => {
        expect(capabilityWords(view('data.create_dataset', 'Create datasets'))).toEqual({
            key: 'approvals.capabilities:data-create-dataset',
        });
        expect(say(en, asksTo(view('data.create_dataset', 'Create datasets')))).toBe('Sebas asks to create datasets');
        expect(say(en, asksTo(view('space.create', 'Create a Space')))).toBe('Sebas asks to create a Space');
        expect(say(en, asksTo(view('app_access_write', 'Let a socio change an app’s data for you')))).toBe(
            'Sebas asks to let a socio change an app’s data for you',
        );
    });

    it('says the server’s label for a capability with no words, never a raw key', () => {
        const plugin = view('plugin.use_github', 'Use GitHub');
        expect(capabilityWords(plugin)).toBe('use GitHub');
        expect(say(en, asksTo(plugin))).toBe('Sebas asks to use GitHub');
    });

    it('says it in the phone’s language, and in en-US where the language lacks it', () => {
        // es-419 for the test only: placeholders, never real Spanish (translations come from the app).
        const spanish = {
            'approvals.card': { bar: { asks: '[es-419] {{socio}} / {{capability}}' } },
            [CAPABILITY_WORDS]: { 'data-create-dataset': '[es-419] data-create-dataset' },
        } as unknown as Record<string, Dictionary>;
        const t = translate('es-419', { ...BUNDLED, 'es-419': spanish });
        expect(say(t, asksTo(view('data.create_dataset', 'Create datasets')))).toBe(
            '[es-419] Sebas / [es-419] data-create-dataset',
        );
        expect(say(t, asksTo(view('schedule.create', 'Create a schedule')))).toBe('[es-419] Sebas / create a schedule');
        expect(say(t, asksTo(view('plugin.use_github', 'Use GitHub')))).toBe('[es-419] Sebas / use GitHub');
    });

    it('titles the card, the bar and the Inbox’s rows with it', () => {
        const request = view('job.save', 'Save a job');
        const idle: ApprovalContext = { state: { busy: null, unconfirmed: false }, blocked: null };
        expect(say(en, approvalCardView(request, idle).title)).toBe('Sebas asks to save a job');
        expect(say(en, approvalBarView([request], idle)!.title)).toBe('Sebas asks to save a job');
        const rows = inboxApprovals([request]);
        expect(JSON.stringify(rows)).toContain('approvals.capabilities:job-save');
    });
});
