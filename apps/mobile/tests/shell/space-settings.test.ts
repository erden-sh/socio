import { describe, expect, it } from 'vitest';

import type { SpacePeopleView } from '@socio/shared/space-memory';

import { memoryOnTheWeb } from '../../src/shell/space-sections';
import {
    candidateRows,
    canRename,
    menuRole,
    personMenu,
    refusalWords,
    removeQuestion,
    renameAllowed,
    settingsView,
    spaceAdminNotice,
    spaceSettingsPath,
} from '../../src/shell/space-settings';
import { en } from '../helpers/words';

// A Space's Settings tab and its editors' actions as words and rules: who may
// act is the server's `access` (the web's `editor`), the roles and Remove in a
// person's menu, Remove's question, and every refusal by its code or status,
// never the server's text.

const VIEW: SpacePeopleView = {
    spaceId: 'ops',
    membersOnly: false,
    people: [
        { userId: 'u-ada', name: 'Ada', role: 'editor', addedBy: null, addedAt: 1 },
        { userId: 'u-bob', name: 'Bob', role: 'member', addedBy: 'u-ada', addedAt: 2 },
    ],
    access: 'editor',
    candidates: [
        { id: 'u-zoe', name: 'Zoë' },
        { id: 'u-eve', name: 'Eve' },
    ],
};

describe('the tab', () => {
    it('lets an editor change it: their people with roles, who may be added, who sees it', () => {
        const view = settingsView(VIEW, 'u-ada');
        expect(view.editor).toBe(true);
        expect(view.canAdd).toBe(true);
        expect(view.candidates).toHaveLength(2);
        expect(view.people.map((row) => [row.name, en(row.roleLabel), row.self])).toEqual([
            ['Ada', 'Editor', true],
            ['Bob', 'Member', false],
        ]);
        expect(view.people[1]!.label.map(en).join(', ')).toBe('Bob, Member');
        expect(en(view.audience)).toBe(
            'Everyone in the workspace sees this Space and everything in it. Its editors choose.',
        );
        expect(canRename(VIEW)).toBe(true);
    });

    it('shows a reader the people and who sees it, with nothing to change', () => {
        const view = settingsView({ ...VIEW, access: 'reader', membersOnly: true }, 'u-bob');
        expect(view.editor).toBe(false);
        expect(view.canAdd).toBe(false);
        expect(view.candidates).toEqual([]);
        expect(en(view.audience)).toMatch(/^Private: only its people and workspace admins see it/);
        expect(canRename({ access: 'reader' })).toBe(false);
        expect(canRename(null)).toBe(false);
    });

    it('offers Add a person only with someone left to add', () => {
        expect(settingsView({ ...VIEW, candidates: [] }, null).canAdd).toBe(false);
    });

    it('opens the web’s settings page for who sees it', () => {
        expect(spaceSettingsPath('every day')).toBe('/spaces/every%20day/settings');
    });

    it('takes a new name that isn’t blank, too long or the same', () => {
        expect(renameAllowed(' Studio ', 'Ops')).toBe(true);
        expect(renameAllowed('   ', 'Ops')).toBe(false);
        expect(renameAllowed('Ops ', 'Ops')).toBe(false);
        expect(renameAllowed('x'.repeat(200), 'Ops')).toBe(false);
    });

    it('finds the people to add as New room’s picker does, accents folded', () => {
        expect(candidateRows(VIEW.candidates, 'zoe').map((c) => c.id)).toEqual(['u-zoe']);
        expect(candidateRows(VIEW.candidates, '')).toHaveLength(2);
    });
});

describe('a person’s menu', () => {
    it('holds the two roles, the one held checked, then Remove, destructive', () => {
        const row = settingsView(VIEW, 'u-ada').people[1]!;
        const menu = personMenu(row);
        expect(
            menu.map((item) => [item.name, en(item.label), item.checked ?? false, item.destructive ?? false]),
        ).toEqual([
            ['role:editor', 'Editor', false, false],
            ['role:member', 'Member', true, false],
            ['remove', 'Remove', false, true],
        ]);
        expect(menuRole('role:editor')).toBe('editor');
        expect(menuRole('role:member')).toBe('member');
        expect(menuRole('remove')).toBeNull();
    });

    it('asks before removing, in words for them or for oneself', () => {
        const ask = removeQuestion({ name: 'Bob', self: false }, false, false);
        expect(en(ask.title)).toBe('Remove Bob');
        expect(en(ask.confirm)).toBe('Remove');
        expect(en(removeQuestion({ name: 'Ada', self: true }, true, false).message)).toMatch(
            /^You stop seeing this private Space/,
        );
        expect(en(removeQuestion({ name: 'Ada', self: true }, false, false).message)).toMatch(/^You are no longer one/);
    });

    it('never promises that a workspace admin loses the Space', () => {
        // Someone else: the phone doesn't know their workspace role, so the words name the exception.
        expect(en(removeQuestion({ name: 'Bob', self: false }, false, false).message)).toBe(
            'Bob is no longer one of this Space’s people. Unless they are a workspace admin, they stop approving its memory.',
        );
        expect(en(removeQuestion({ name: 'Bob', self: false }, true, true).message)).toBe(
            'Unless Bob is a workspace admin, they stop seeing this private Space, its pages and its memory.',
        );
        // Oneself, as an admin, open or private: they keep it.
        for (const membersOnly of [false, true]) {
            expect(en(removeQuestion({ name: 'Ada', self: true }, membersOnly, true).message)).toBe(
                'You are no longer one of this Space’s people. As a workspace admin you still see it and approve its memory.',
            );
        }
    });
});

describe('what an action came to', () => {
    it('words refusals by code, the web’s own', () => {
        expect(en(refusalWords({ kind: 'decide', decision: 'approve' }, 'memory.proposal_not_waiting', 409))).toBe(
            'That proposal is no longer waiting.',
        );
        expect(en(refusalWords({ kind: 'decide', decision: 'approve' }, 'memory.entries_full', 409))).toBe(
            'This Space has 500 entries in use: retire some first.',
        );
        expect(en(refusalWords({ kind: 'role' }, 'spaces.person_not_in_workspace', 400))).toBe(
            'That person is not in the workspace.',
        );
        expect(en(refusalWords({ kind: 'rename' }, 'spaces.name_invalid', 400))).toBe(
            'Enter a Space name (up to 60 characters).',
        );
    });

    it('words a code it doesn’t know by status, else the action’s own failure', () => {
        expect(en(refusalWords({ kind: 'remove' }, 'spaces.something_new', 403))).toBe(
            'Only this Space’s editors can do that.',
        );
        expect(en(refusalWords({ kind: 'remove' }, null, 404))).toBe('Space not found.');
        expect(en(refusalWords({ kind: 'rename' }, null, 400))).toBe('Enter a Space name (up to 60 characters).');
        expect(en(refusalWords({ kind: 'rename' }, null, 409))).toBe('Could not rename the Space. Try again.');
        expect(en(refusalWords({ kind: 'role' }, null, 409))).toBe('Could not save. Try again.');
        expect(en(refusalWords({ kind: 'decide', decision: 'reject' }, null, 418))).toBe('Could not save. Try again.');
    });

    it('says offline, no answer and done in the phone’s and the web’s words', () => {
        expect(en(spaceAdminNotice({ kind: 'remove' }, { outcome: 'offline' }))).toBe('Needs a connection');
        expect(en(spaceAdminNotice({ kind: 'role' }, { outcome: 'no-answer' }))).toMatch(
            /^No answer from the workspace/,
        );
        expect(en(spaceAdminNotice({ kind: 'rename' }, { outcome: 'done' }))).toBe('Space renamed.');
        expect(en(spaceAdminNotice({ kind: 'decide', decision: 'approve' }, { outcome: 'done' }))).toBe(
            'Approved. Socios use it now.',
        );
        expect(en(spaceAdminNotice({ kind: 'decide', decision: 'reject' }, { outcome: 'done' }))).toBe(
            'Proposal rejected.',
        );
        expect(spaceAdminNotice({ kind: 'role' }, { outcome: 'done' })).toBeNull();
        expect(spaceAdminNotice({ kind: 'remove' }, { outcome: 'left' })).toBeNull();
    });

    it('tells an editor which memory writes stay on the web', () => {
        expect(en(memoryOnTheWeb(true))).toBe('Edit before approving, add, change and retire entries on the web.');
        expect(en(memoryOnTheWeb(false))).toBe('Approve, propose and change entries on the web.');
    });
});
