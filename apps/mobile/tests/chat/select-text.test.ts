import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { COPY, messageMenu, saidMenu, SELECT_TEXT, SHARE } from '../../src/chat/long-press';
import { REACTION_WORDS } from '../../src/chat/reactions';
import { SELECT_TEXT_HINT, SELECT_TEXT_TITLE, selectableText, selectableView } from '../../src/chat/select-text';
import { chosenAction, MENU_SYMBOLS, nativeMenuItems } from '../../src/shell/native-menu';
import { en, enView } from '../helpers/words';

// Select text (a TestFlight report, 2026-12-03: "Allow selecting specific
// parts of a message on long tap"): the message menu's action and the sheet's
// rules, under Node.

const read = (file: string) => readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8');

describe('Select text in the message menu', () => {
    it('sits between Copy and Share, for the person’s messages and replies alike', () => {
        expect(enView(SELECT_TEXT)).toEqual({ name: 'select-text', label: 'Select text' });
        expect(messageMenu(null).map((action) => action.name)).toEqual([COPY.name, SELECT_TEXT.name, SHARE.name]);
        // With Reply and a stored reply's reactions too.
        const menu = messageMenu(
            [{ kind: 'up', label: REACTION_WORDS.up, on: false, count: null, accessibilityLabel: REACTION_WORDS.up }],
            true,
        );
        expect(menu.map((action) => action.name)).toEqual(['reply', 'copy', 'select-text', 'share', 'react:up']);
    });

    it('draws an SF Symbol on iOS and none on Android, and runs when chosen', () => {
        expect(MENU_SYMBOLS[SELECT_TEXT.name]).toBe('selection.pin.in.out');
        expect(nativeMenuItems(saidMenu([SELECT_TEXT], en), 'ios')[0]).toMatchObject({
            id: 'select-text',
            title: 'Select text',
            image: 'selection.pin.in.out',
        });
        expect(nativeMenuItems(saidMenu([SELECT_TEXT], en), 'android')[0]).toEqual({
            id: 'select-text',
            title: 'Select text',
        });
        expect(chosenAction(saidMenu(messageMenu(null), en), 'select-text')?.name).toBe(SELECT_TEXT.name);
    });

    it('opens the sheet from the chat screen with the message’s text', () => {
        const chat = read('screens/chat.tsx');
        expect(chat).toMatch(/name === SELECT_TEXT\.name\) \{\s*setSelecting\(row\.text\);/);
        expect(chat).toMatch(
            /useRouteSheet\(selecting === null \? null : selectTextSheet\(selecting, say\), \(\) => setSelecting\(null\)\)/,
        );
    });
});

describe('the Select text sheet', () => {
    it('selects with a read-only text input on iOS and selectable text on Android', () => {
        expect(selectableView('ios')).toBe('read-only-input');
        expect(selectableView('android')).toBe('selectable-text');
        const sheet = read('screens/select-text.tsx');
        // iOS: a UITextView that isn't editable still selects any range.
        expect(sheet).toMatch(/<TextInput[^>]*editable=\{false\}[^>]*multiline/s);
        // Android: editable={false} disables a TextInput, so selectable text there.
        expect(sheet).toMatch(/<Text testID="select-text-words" selectable/);
        // A tall native sheet with its title and hint.
        expect(sheet).toMatch(/tall: true/);
        expect(en(SELECT_TEXT_TITLE)).toBe('Select text');
        expect(en(SELECT_TEXT_HINT)).toBe('Select any part to copy or share it.');
    });

    it('shows the message’s text as Copy copies it, Markdown source included, without trailing blank space', () => {
        const reply = 'I like the **deck**: [deck](https://example.com/a.pdf#page=7)\n\n';
        expect(selectableText(reply)).toBe('I like the **deck**: [deck](https://example.com/a.pdf#page=7)');
        expect(selectableText('  Your thoughts please\nhttps://example.com/x  ')).toBe(
            '  Your thoughts please\nhttps://example.com/x',
        );
    });
});
