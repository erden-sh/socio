import { serverText } from '../../src/server/composition/i18n.js';

/**
 * Notifications' words in en-US, as plain text: what a person who never
 * chose a language reads (`ServerTextShape.tFor`), over the source
 * dictionaries the tests build in memory.
 */
export const englishT = serverText(() => null).tFor('anyone', 'plain');

/** The Telegram bot's words in en-US, as plain text (the bot sends no parse mode). */
export const botEnglish = serverText(() => null).tFor('anyone', 'plain');
