// Cutting text short between graphemes (`@socio/shared/graphemes`): a room
// notice's preview and a Telegram caption never split an emoji, a flag, a
// skin tone or a letter with its marks.
import { expect, it } from 'vitest';

import { cutText, graphemes } from '@socio/shared/graphemes';
import { noticePreview, ROOM_NOTICE_PREVIEW } from '@socio/shared/rooms/room-notices';

import { CAPTION_LIMIT, captionOf } from '../src/server/telegram/telegram-notify.js';

const FAMILY = '👨‍👩‍👧‍👦'; // a ZWJ sequence: 11 UTF-16 units
const FLAG = '🇺🇾'; // two regional indicators: 4 units
const WAVE = '👋🏽'; // a skin tone: 4 units
const ACCENTED = 'e\u0301\u0323'; // e with two combining marks: 3 units

/** Whether `cut` is whole graphemes of `text` (its start), then "…". */
const whole = (text: string, cut: string) => {
    const kept = graphemes(cut.endsWith('…') ? cut.slice(0, -1) : cut);
    const parts = graphemes(text);
    return kept.every((part, index) => part === parts[index]);
};

it('counts a ZWJ emoji, a flag, a skin tone and a letter with marks as one grapheme each', () => {
    expect(graphemes(`${FAMILY}${FLAG}${WAVE}${ACCENTED}`)).toEqual([FAMILY, FLAG, WAVE, ACCENTED]);
});

it('keeps the preview’s length in UTF-16 units, "…" included, and never splits a grapheme', () => {
    // As before: whitespace folded, short text as it is, at most 280 units.
    expect(noticePreview('a\n\n b')).toBe('a b');
    expect(noticePreview('x'.repeat(400))).toBe(`${'x'.repeat(ROOM_NOTICE_PREVIEW - 1)}…`);
    expect(noticePreview('x'.repeat(ROOM_NOTICE_PREVIEW))).toHaveLength(ROOM_NOTICE_PREVIEW);
    for (const emoji of [FAMILY, FLAG, WAVE, ACCENTED]) {
        for (let pad = 0; pad < emoji.length + 1; pad++) {
            const text = `${'x'.repeat(ROOM_NOTICE_PREVIEW - 1 - pad)}${emoji.repeat(3)}`;
            const preview = noticePreview(text);
            expect(preview.length).toBeLessThanOrEqual(ROOM_NOTICE_PREVIEW);
            expect(preview.endsWith('…')).toBe(true);
            expect(whole(text, preview)).toBe(true);
        }
    }
    // A cut where the emoji would no longer fit leaves it out whole.
    expect(cutText(`ab${FAMILY}cd`, 6)).toBe('ab…');
    expect(cutText(`ab${FLAG}cd`, 7)).toBe(`ab${FLAG}…`);
    expect(cutText(`ab${WAVE}cd`, 5)).toBe('ab…');
    expect(cutText(`ab${ACCENTED}cd`, 5)).toBe('ab…');
    expect(cutText(`ab${ACCENTED}cd`, 6)).toBe(`ab${ACCENTED}…`);
    expect(cutText(`${FAMILY}`, 5)).toBe('…');
});

it('cuts a Telegram caption’s body between graphemes, the title and link whole', () => {
    const url = 'https://brain.test/chats/thread-1';
    for (const emoji of [FAMILY, FLAG, WAVE, ACCENTED]) {
        const body = emoji.repeat(CAPTION_LIMIT);
        const caption = captionOf({ title: 'Mingo', body, url } as never);
        expect(caption.length).toBeLessThanOrEqual(CAPTION_LIMIT);
        expect(caption.startsWith('Mingo\n')).toBe(true);
        expect(caption.endsWith(`…\n\n${url}`)).toBe(true);
        const kept = caption.slice('Mingo\n'.length, -`…\n\n${url}`.length);
        expect(graphemes(kept).every((part) => part === emoji)).toBe(true);
    }
});
