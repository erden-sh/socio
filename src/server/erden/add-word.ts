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
import { between, eolOf, keyOf, read, type Read } from './write-words.js';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const OWL = 'http://www.w3.org/2002/07/owl#';
const LABEL = `${RDFS}label`;
/** What says that something is a word (`words.ts`). */
const KINDS = new Set([
    `${OWL}Class`,
    `${RDFS}Class`,
    `${RDF}Property`,
    ...['ObjectProperty', 'DatatypeProperty', 'AnnotationProperty'].map((name) => OWL + name),
]);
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
    for (const file of erdenFilesInOrder(files).filter((name) => !name.endsWith(ERDEN_SHAPES_SUFFIX))) {
        began(file);
        readings.set(file, read(files[file]!));
    }
    /** Everything the files say something of, and what is a word of it. */
    const said = new Set<string>();
    const words = new Set<string>();
    const labels = new Map<string, string[]>();
    /** How many labels are in each language. */
    const spoken = new Map<string, number>();
    for (const { statements } of readings.values()) {
        for (const { quad } of statements) {
            const { subject, predicate, object } = quad;
            said.add(subject.id);
            if (KINDS.has(object.value) && predicate.value === `${RDF}type`) {
                words.add(subject.id);
            } else if (predicate.value === LABEL && object.termType === 'Literal') {
                labels.set(subject.id, [...(labels.get(subject.id) ?? []), object.value]);
                spoken.set(object.language, (spoken.get(object.language) ?? 0) + 1);
            }
        }
    }
    const wanted = readsAs(label);
    const twin = [...words].find((iri) =>
        (labels.get(iri) ?? [lastName(iri)]).some((called) => readsAs(called) === wanted),
    );
    if (twin) {
        return { refused: 'taken', iri: twin };
    }

    const [usual] = [...spoken].sort((a, b) => b[1] - a[1]);
    const language = usual ? usual[0] : (languages[0]?.split('-')[0] ?? '');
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
