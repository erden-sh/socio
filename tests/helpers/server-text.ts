import { serverText } from '../../src/server/composition/i18n.js';

/**
 * Notifications' words in en-US, as plain text: what a person who never
 * chose a language reads (`ServerTextShape.tFor`), over the source
 * dictionaries the tests build in memory.
 */
export const englishT = serverText(() => null).tFor('anyone', 'plain');
