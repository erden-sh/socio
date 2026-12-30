/**
 * Adds a word to a project: what it is called and what it means, as a class at
 * the end of the first words file, or in a new one. As with a changed text
 * (`write-words.ts`), whatever the file said stays, or nothing is written.
 *
 * Files a save let in (`files.ts`) can still take the parser long, so only
 * `files-main.ts` calls this.
 */
import { DataFactory } from 'n3';

import { ERDEN_SHAPES_SUFFIX, erdenFilesInOrder, type AddErdenWordBody } from '@socio/shared/erden/api';
import { readsAs } from '@socio/shared/erden/called';
import { startOf } from '@socio/shared/erden/example';

import { lastName } from './names.js';
import { chosen, shownWords } from './words.js';
import { between, eolOf, keyOf, read, type Read } from './write-words.js';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const OWL = 'http://www.w3.org/2002/07/owl#';
const LABEL = `${RDFS}label`;
/** The file of a project that has none for words. */
const FIRST_FILE = 'words.ttl';

export type WordAdded =
    | { files: Record<string, string>; iri: string }
    /** A word is called that already. */
    | { refused: 'taken'; iri: string }
    /** Nothing can be put into this file safely. */
    | { refused: 'unsure'; file: string };

/** `Active customer` as `ActiveCustomer`: letters and digits of any script, without accents. */
export const nameFor = (label: string) =>
    label
        .normalize('NFKD')
        .replace(/\p{M}+/gu, '')
        .normalize('NFC')
        .split(/[^\p{L}\p{N}]+/u)
        .map((part) => part.replace(/^\p{L}/u, (letter) => letter.toUpperCase()))
        .join('') || 'Word';

export function addWord(
    files: Readonly<Record<string, string>>,
    namespace: string,
    { label, meaning }: AddErdenWordBody,
    languages: readonly string[],
    began: (file: string) => void = () => {},
): WordAdded {
    const readings = new Map<string, Read>();
    /**
     * Everything any file says something of, the rules too: a rule that is a
     * class as well is about all of that class, so a word may never become one.
     */
    const said = new Set<string>();
    for (const file of erdenFilesInOrder(files)) {
        began(file);
        const reading = read(files[file]!);
        if (!file.endsWith(ERDEN_SHAPES_SUFFIX)) {
            readings.set(file, reading);
        }
        for (const { quad } of reading.statements) {
            said.add(quad.subject.id);
        }
    }
    const statements = [...readings].flatMap(([file, reading]) =>
        reading.statements.map(({ quad: { subject, predicate, object } }) => ({
            iri: subject.id,
            file,
            says: predicate.value,
            object,
        })),
    );
    const words = shownWords(statements);
    const wanted = readsAs(label);
    const twin = words.find(({ iri, labels }) =>
        (labels.length ? labels.map(({ text }) => text) : [lastName(iri)]).some((called) => readsAs(called) === wanted),
    );
    if (twin) {
        return { refused: 'taken', iri: twin.iri };
    }

    /** How many words have a label in each language. */
    const spoken = new Map<string, number>();
    for (const { labels } of words) {
        for (const lang of new Set(labels.map((said) => said.lang ?? ''))) {
            spoken.set(lang, (spoken.get(lang) ?? 0) + 1);
        }
    }
    // The one most words are called in; of several as common, the one its reader gets.
    const most = Math.max(...spoken.values());
    const usual = chosen(
        [...spoken].flatMap(([lang, count]) => (count === most ? [{ text: '', lang }] : [])),
        languages,
    );
    const language = usual ? usual.lang : (languages[0]?.split('-')[0] ?? '');
    const name = nameFor(label);
    let iri = namespace + name;
    for (let n = 2; said.has(iri); n++) {
        iri = `${namespace}${name}${n}`;
    }

    const [file = FIRST_FILE] = readings.keys();
    const before = files[file] ?? startOf(file, namespace);
    const reading = readings.get(file) ?? read(before);
    const eol = eolOf(before);
    /** An address as short as the file's prefixes allow. */
    const short = (address: string, base: string) => {
        const prefix = [...reading.prefixes].find(([, start]) => start === base)?.[0];
        return prefix === undefined ? `<${address}>` : `${prefix}:${address.slice(base.length)}`;
    };
    const text = (value: string) => between('"', value, eol) + (language && `@${language}`);
    const block = [
        `${short(iri, namespace)} a ${short(`${OWL}Class`, OWL)} ;`,
        `    ${short(LABEL, RDFS)} ${text(label)} ;`,
        `    ${short(`${RDFS}comment`, RDFS)} ${text(meaning)} .`,
        '',
    ].join(eol);
    const now = `${before}${/(?:^|\n)$/.test(before) ? '' : eol}${/(?:^|\n\r?\n)$/.test(before) ? '' : eol}${block}`;

    const { namedNode, literal, quad } = DataFactory;
    const wantedNow = [
        ...reading.statements.map((statement) => keyOf(statement.quad)),
        keyOf(quad(namedNode(iri), namedNode(`${RDF}type`), namedNode(`${OWL}Class`))),
        keyOf(quad(namedNode(iri), namedNode(LABEL), literal(label, language || undefined))),
        keyOf(quad(namedNode(iri), namedNode(`${RDFS}comment`), literal(meaning, language || undefined))),
    ];
    let sure = false;
    try {
        const { statements } = read(now);
        sure =
            statements.length === wantedNow.length &&
            statements.every((statement, i) => keyOf(statement.quad) === wantedNow[i]);
    } catch {
        // Not Turtle any more.
    }
    return sure ? { files: { [file]: now }, iri } : { refused: 'unsure', file };
}
