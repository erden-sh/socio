/**
 * What a project's files say in words: each class and property they declare,
 * what it means, what it is a kind of and the rules it has to keep. Files a
 * save let in (`files.ts`) can still take the parser long, so only
 * `files-main.ts` calls this.
 */
import { Parser, type Term } from 'n3';

import {
    ERDEN_WORD_LIMITS,
    erdenFilesInOrder,
    type ErdenText,
    type ErdenWord,
    type ErdenWordRef,
    type ErdenWords,
} from '@socio/shared/erden/api';

import { lastName } from './names.js';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const OWL = 'http://www.w3.org/2002/07/owl#';
const SH = 'http://www.w3.org/ns/shacl#';
const CLASSES = new Set([`${OWL}Class`, `${RDFS}Class`]);
const PROPERTIES = new Set([
    `${RDF}Property`,
    ...['ObjectProperty', 'DatatypeProperty', 'AnnotationProperty'].map((name) => OWL + name),
]);
const SHAPES = new Set([`${SH}NodeShape`, `${SH}PropertyShape`]);
/** Rules made of other rules: no message of theirs says which. */
const COMBINED = new Set(['node', 'and', 'or', 'not', 'xone', 'qualifiedValueShape'].map((name) => SH + name));
const TARGETS = new Set(['targetClass', 'targetSubjectsOf', 'targetObjectsOf'].map((name) => SH + name));

interface Said extends ErdenText {
    file: string;
}
/** All that is said of one thing, in the order of the files. */
class Thing {
    kind?: ErdenWord['kind'];
    shape = false;
    off = false;
    /** The files that say what it is: its kind, its label or its meaning. */
    files = new Set<string>();
    labels: Said[] = [];
    meanings: Said[] = [];
    messages: Said[] = [];
    broader = new Set<string>();
    targets = new Set<string>();
    parts = new Set<string>();
}

/** Never between the two halves of a character. */
const cut = (text: string, most: number) =>
    text.length > most
        ? `${text
              .slice(0, most)
              .replace(/[\uD800-\uDBFF]$/, '')
              .trimEnd()}…`
        : text;
const shortName = (iri: string) => cut(lastName(iri) || iri, ERDEN_WORD_LIMITS.name);
const textOf = ({ text, lang }: ErdenText, most: number = ERDEN_WORD_LIMITS.text): ErdenText => ({
    text: cut(text, most),
    ...(lang ? { lang } : {}),
});

/** The first in the reader's language, wherever it is spoken, else in English, else in none, else the first there is. */
function chosen<T extends ErdenText>(texts: readonly T[], locale: string): T | undefined {
    const wanted = locale.toLowerCase();
    const language = wanted.split('-')[0]!;
    const order = [
        (lang: string) => lang === wanted,
        (lang: string) => lang === language,
        (lang: string) => lang.startsWith(`${language}-`),
        (lang: string) => lang === 'en',
        (lang: string) => lang.startsWith('en-'),
        (lang: string) => lang === '',
        () => true,
    ];
    for (const fits of order) {
        const found = texts.find(({ lang = '' }) => fits(lang.toLowerCase()));
        if (found) {
            return found;
        }
    }
    return undefined;
}

/**
 * What a file says otherwise than the text shown, `first`: in the same language
 * or, when the file has none in it, in the one the reader would get, if that can
 * be compared. In a language only this file has, it may be a translation.
 */
function others(texts: readonly Said[], first: Said | undefined, file: string, locale: string): ErdenText[] {
    const here = texts.filter((said) => said.file === file);
    const lang = here.some((said) => said.lang === first?.lang) ? first?.lang : chosen(here, locale)?.lang;
    const shown =
        lang === first?.lang ? [first] : texts.filter((said) => said.file === first?.file && said.lang === lang);
    return shown.length
        ? here
              .filter((said) => said.lang === lang && !shown.some((one) => one?.text === said.text))
              .map((said) => textOf(said))
        : [];
}

/** `began` is told of each file as it is begun. */
export function wordsOf(
    files: Readonly<Record<string, string>>,
    locale: string,
    began: (file: string) => void = () => {},
): ErdenWords {
    const things = new Map<string, Thing>();
    /** Whether the files say more than this can show. */
    let rest = false;
    for (const file of erdenFilesInOrder(files)) {
        began(file);
        for (const { subject, predicate, object } of new Parser({ format: 'text/turtle' }).parse(files[file]!)) {
            const thing = things.get(subject.id) ?? new Thing();
            things.set(subject.id, thing);
            rest = !note(thing, predicate.value, object, file) || rest;
        }
    }

    const words = [...things].filter(
        ([id, { kind }]) => kind && !id.startsWith('_:') && !id.startsWith('http://www.w3.org/'),
    );
    words.sort(([, a], [, b]) => Number(a.kind === 'property') - Number(b.kind === 'property'));
    const shown = words.slice(0, ERDEN_WORD_LIMITS.words);
    const place = new Map(shown.map(([iri], i) => [iri, i]));
    const refTo = (iri: string): ErdenWordRef => {
        const label = chosen(things.get(iri)?.labels ?? [], locale);
        const word = place.get(iri);
        return {
            ...(label ? textOf(label, ERDEN_WORD_LIMITS.name) : { text: shortName(iri) }),
            ...(word === undefined ? {} : { word }),
        };
    };

    // Each rule's words once, however many words it is about.
    const rules = new Map<string, { at: number; text: ErdenText }>();
    const rulesOf = new Map<string, Set<number>>();
    for (const [id, thing] of things) {
        // A class that is a shape is about itself.
        const targets = thing.shape && thing.kind === 'class' ? [...thing.targets, id] : [...thing.targets];
        if (!targets.length) {
            continue;
        }
        const about: number[] = [];
        const seen = new Set([id]);
        for (const part of seen) {
            const { off, messages, parts } = things.get(part) ?? new Thing();
            if (off) {
                continue;
            }
            const first = chosen(messages, locale);
            rest ||= !first && !parts.size;
            for (const said of messages.filter(({ lang }) => first && lang === first.lang)) {
                const text = textOf(said);
                const key = `${text.lang ?? ''} ${text.text}`;
                const rule = rules.get(key) ?? { at: rules.size, text };
                rules.set(key, rule);
                about.push(rule.at);
            }
            for (const next of parts) {
                seen.add(next);
            }
        }
        for (const target of targets) {
            // About something the project doesn't declare: no word to show it under.
            rest ||= !things.get(target)?.kind;
            const all = rulesOf.get(target) ?? new Set();
            rulesOf.set(target, all);
            for (const at of about) {
                all.add(at);
            }
        }
    }

    const { text: longest, rules: most } = ERDEN_WORD_LIMITS;
    rest ||= [...things.values()].some(
        ({ labels, meanings, messages, broader }) =>
            broader.size > most ||
            [labels, meanings, messages].some((all) => all.some(({ text }) => text.length > longest)),
    );
    return {
        words: shown.map(([iri, thing]) => {
            const label = chosen(thing.labels, locale);
            const meaning = chosen(thing.meanings, locale);
            const file = (meaning ?? label)?.file ?? [...thing.files][0];
            const kept = new Map<number, ErdenWord['rules'][number]>();
            const above = new Set([iri]);
            for (const each of above) {
                for (const rule of rulesOf.get(each) ?? []) {
                    if (!kept.has(rule)) {
                        kept.set(rule, { rule, ...(each === iri ? {} : { from: refTo(each) }) });
                    }
                }
                for (const next of thing.kind === 'class' ? (things.get(each)?.broader ?? []) : []) {
                    above.add(next);
                }
            }
            return {
                kind: thing.kind!,
                name: shortName(iri),
                ...(label ? { label: textOf(label) } : {}),
                ...(meaning ? { meaning: textOf(meaning) } : {}),
                also: [...thing.files]
                    .map((of) => ({
                        file: of,
                        labels: others(thing.labels, label, of, locale),
                        meanings: others(thing.meanings, meaning, of, locale),
                    }))
                    .filter(({ file: of, labels, meanings }) => of !== file || labels.length || meanings.length),
                kindOf: [...thing.broader].slice(0, ERDEN_WORD_LIMITS.rules).map(refTo),
                rules: [...kept.values()].slice(0, ERDEN_WORD_LIMITS.rules),
                moreRules: Math.max(0, kept.size - ERDEN_WORD_LIMITS.rules),
            };
        }),
        rules: [...rules.values()].map(({ text }) => text),
        moreWords: words.length - shown.length,
        rest,
    };
}

/** Keeps what one statement says of a thing; false when that can't be put in words. */
function note(thing: Thing, says: string, object: Term, file: string): boolean {
    const { value } = object;
    const said = { text: value, lang: object.termType === 'Literal' ? object.language : '', file };
    const named = object.termType === 'NamedNode';
    if (says === `${RDF}type`) {
        if (CLASSES.has(value) || PROPERTIES.has(value)) {
            thing.kind = CLASSES.has(value) ? 'class' : 'property';
            thing.files.add(file);
        }
        thing.shape ||= SHAPES.has(value);
        return thing.kind !== undefined || thing.shape;
    }
    if (says === `${RDFS}label` || says === `${RDFS}comment`) {
        (says === `${RDFS}label` ? thing.labels : thing.meanings).push(said);
        thing.files.add(file);
        return true;
    }
    if (says === `${RDFS}subClassOf` || says === `${RDFS}subPropertyOf`) {
        thing.kind ??= says === `${RDFS}subClassOf` ? 'class' : 'property';
        if (named) {
            thing.broader.add(object.id);
        }
        return named;
    }
    if (TARGETS.has(says)) {
        thing.targets.add(object.id);
    } else if (says === `${SH}property`) {
        thing.parts.add(object.id);
    } else if (says === `${SH}message`) {
        thing.messages.push(said);
    } else if (says === `${SH}deactivated`) {
        thing.off = value === 'true' || value === '1';
    }
    // What a rule asks for, its message says.
    return says.startsWith(SH) && !COMBINED.has(says);
}
