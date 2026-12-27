import { describe, expect, it } from 'vitest';

import { taskHeader } from '../../src/factory/card-project';
import { finishedLine, finishedRowLine } from '../../src/factory/inbox-view';
import {
    isGeneratedLabel,
    NO_PROFILE_NAME,
    profileName,
    UNNAMED_TASK,
    whoWords,
} from '../../src/factory/profile-words';
import { liveSessionInfo } from '../../src/factory/session-info-view';
import { holderSessionRow, rowTitle, sessionRows } from '../../src/factory/sessions-view';
import { sourceLine } from '../../src/factory/waiting-view';
import { whoLine } from '../../src/factory/work-view';

// factory-393: a profile with no name the owner set showed its made-up label ("p-744eccfe069d") wherever
// the app names a profile. The account's name now stands alone there.

const NOW = 1_700_000_000_000;
const MADE_UP = 'p-744eccfe069d';

const session = (over: Record<string, unknown> = {}) =>
    ({
        id: 's-1',
        name: 'docs',
        label: MADE_UP,
        account: 'ING (Pro Max)',
        state: 'working',
        since: NOW,
        text: '',
        more: false,
        reply: true,
        ...over,
    }) as never;

describe("a profile's name beside its account", () => {
    it("knows the broker's made-up labels, a Codex home's too, and nothing an owner would type", () => {
        expect(isGeneratedLabel(MADE_UP)).toBe(true);
        expect(isGeneratedLabel('x-1193bdb6cbf6')).toBe(true);
        for (const label of ['Main', 'CBN (Ultra)', 'p-main', 'p-744eccfe069', 'P-744ECCFE069D']) {
            expect(isGeneratedLabel(label)).toBe(false);
        }
        expect(profileName(MADE_UP)).toBe(null);
        expect(profileName('Main')).toBe('Main');
    });

    it('says the account alone for a made-up label, and the label alone with no account', () => {
        expect(whoWords('ING (Pro Max)', MADE_UP)).toBe('ING (Pro Max)');
        expect(whoWords('CBN (Ultra)', 'Main')).toBe('CBN (Ultra) · Main');
        expect(whoWords(null, 'Main')).toBe('Main');
        expect(whoWords(null, MADE_UP)).toBe(NO_PROFILE_NAME);
    });

    it('never shows a made-up label in a row, a who line, a finished line or the session info', () => {
        const task = { account: 'ING (Pro Max)', label: MADE_UP } as never;
        expect(whoLine(task)).toBe('ING (Pro Max)');
        expect(sourceLine({ account: 'ING (Pro Max)', label: MADE_UP } as never)).toBe('ING (Pro Max)');
        const [row] = sessionRows(null, [session()], null);
        expect(row?.who).toBe('ING (Pro Max)');
        expect(holderSessionRow(session()).who).toBe(NO_PROFILE_NAME);
        // A title that would repeat the line under it falls back to the profile's name, never a made-up one.
        expect(rowTitle('Build', 'Build', MADE_UP)).toBe('Build');
        expect(rowTitle('Build', 'Build', 'Main')).toBe('Main');
        const result = { state: 'done', label: MADE_UP, text: '' } as never;
        expect(finishedLine(result)).toBe('Done');
        expect(finishedRowLine({ state: 'failed', label: MADE_UP, text: 'Gate failed' } as never)).toBe(
            'Failed: Gate failed',
        );
        expect(finishedLine({ state: 'done', label: 'Main', text: '' } as never)).toBe('Done · Main');
        const info = liveSessionInfo(session(), null, NOW);
        expect(info.rows.find((r) => r.label === 'Profile')?.value).toBe(NO_PROFILE_NAME);
        // A card with no project says its goal rather than a made-up label.
        expect(taskHeader({ task: 't-1', goal: 'Fix the gate', label: MADE_UP }, null, null).who).toBe('Fix the gate');
        expect(taskHeader({ task: 't-1', goal: '', label: 'Main' }, null, null).who).toBe('Main');
        expect(taskHeader({ task: 't-1', goal: ' ', label: MADE_UP }, null, null).who).toBe(UNNAMED_TASK);
    });
});

describe('a choice between profiles', () => {
    it('says "Unnamed profile" for one made-up label, numbered when there are several', async () => {
        const { profileChoiceNames } = await import('../../src/factory/profile-words');
        expect([...profileChoiceNames(['Main', MADE_UP]).values()]).toEqual(['Main', 'Unnamed profile']);
        expect([...profileChoiceNames([MADE_UP, 'Main', 'x-1193bdb6cbf6']).values()]).toEqual([
            'Unnamed profile 1',
            'Main',
            'Unnamed profile 2',
        ]);
    });
});
