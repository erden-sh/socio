// Select text (a TestFlight report, 2026-12-03: "Allow selecting specific
// parts of a message on long tap"): the message menu's Select text opens the
// message's words in a sheet where the system's selection handles work, so
// the person copies any part (a link, a line) rather than the whole message,
// which is Copy's. It shows what Copy copies: the message's text as sent or
// written, a reply's Markdown source included, so a link's address is there
// to pick and nothing the selection gives differs from what Copy would.
//
// Each platform's selectable view: on iOS a read-only multiline TextInput (a
// UITextView that isn't editable still selects any range; React Native's
// `<Text selectable>` there offers only Copy of the whole text), on Android
// `<Text selectable>` (a TextView with `setTextIsSelectable`, handles and
// all; a TextInput with `editable={false}` is disabled there and selects
// nothing). Its title and hint are keys of `app.chat` (words.ts), which the
// sheet says; the message's words are data. No React Native here: tests/chat
// runs it under Node.

import { chat as line } from '../i18n/words';

export const SELECT_TEXT_TITLE = line('select-text.title');
export const SELECT_TEXT_HINT = line('select-text.hint');

/** How `os` shows the words: a read-only text input (iOS) or selectable text (Android). */
export type SelectableView = 'read-only-input' | 'selectable-text';

export const selectableView = (os: string): SelectableView => (os === 'ios' ? 'read-only-input' : 'selectable-text');

/** The words the sheet shows: the message's, without the blank lines and spaces at its end. */
export const selectableText = (text: string): string => text.trimEnd();
