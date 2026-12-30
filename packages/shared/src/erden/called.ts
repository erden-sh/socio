/** Words of a project that read the same, for a screen that shows them: each says where the others are. */
import type { ErdenText, ErdenWord } from './api.js';

/** Other words called the same that show under one. */
const MOST_CALLED = 5;

/** What someone reads as a word's name. */
export const calledOf = ({ label, name }: ErdenWord): ErdenText => label ?? { text: name };

/** The same for two names that read the same, whatever their case and spaces. An accent may be part of its letter or follow it. */
export const readsAs = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase().normalize('NFC');
const keyOf = (word: ErdenWord) => readsAs(calledOf(word).text);

/** The others in one file that are called like a word. */
export interface CalledTheSame {
    file: string;
    /** The word's own file. */
    here: boolean;
    /** Their places among the words. */
    words: number[];
    /** How many more there are than show, on the last line only. */
    more: number;
}

/** For each word, a line for each file that has others called the same. */
export function calledTheSame(words: readonly ErdenWord[]): CalledTheSame[][] {
    const places = new Map<string, number[]>();
    for (const [i, word] of words.entries()) {
        const key = keyOf(word);
        places.set(key, [...(places.get(key) ?? []), i]);
    }
    return words.map((word, i) => {
        const others = places.get(keyOf(word))!.filter((other) => other !== i);
        const shown = others.slice(0, MOST_CALLED);
        const files = [...new Set(shown.map((other) => words[other]!.file))];
        return files.map((file, n) => ({
            file,
            here: file === word.file,
            words: shown.filter((other) => words[other]!.file === file),
            more: n === files.length - 1 ? others.length - shown.length : 0,
        }));
    });
}
