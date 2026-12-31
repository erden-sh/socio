/**
 * What a project's files say in words: each class and property they declare,
 * what it means, what it is a kind of and the rules it has to keep. They are
 * read as Erden's check reads them: only a rules file (`….shapes.ttl`) has
 * rules, and what it says of the words themselves counts for nothing.
 *
 * Whatever isn't shown is told of (`rest`), so what isn't known here counts as
 * left out. Files a save let in (`files.ts`) can still take the parser long, so
 * only `files-main.ts` calls this.
 */
import { Parser, type Term } from 'n3';

import {
    ERDEN_SHAPES_SUFFIX,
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
/** What a rule may ask for that its message says. Anything else, such as rules made of other rules, is left for the files. */
const SAID_BY_MESSAGE = new Set(
    `path minCount maxCount datatype class nodeKind minInclusive maxInclusive minExclusive maxExclusive minLength
    maxLength pattern flags languageIn uniqueLang equals disjoint lessThan lessThanOrEquals closed ignoredProperties
    hasValue in order`
        .split(/\s+/)
        .map((name) => SH + name),
);
type Kind = ErdenWord['kind'];
/** What each kind of target is about. */
const TARGETS = new Map<string, Kind>([
    [`${SH}targetClass`, 'class'],
    [`${SH}targetSubjectsOf`, 'property'],
    [`${SH}targetObjectsOf`, 'property'],
]);

interface Said extends ErdenText {
    file: string;
}
/** What the words files say of one thing, in their order. */
class Thing {
    /** More than one: it is shown as a class. */
    kinds = new Set<Kind>();
    /** The files that say what it is: its kind, its label, its meaning or what it is a kind of. */
    files = new Set<string>();
    labels: Said[] = [];
    meanings: Said[] = [];
    broader = { class: new Set<string>(), property: new Set<string>() };

    get kind(): Kind | undefined {
        return this.kinds.has('class') ? 'class' : [...this.kinds][0];
    }
}
/** The file a word is shown to be in: its meaning's or, without one, its label's; else the first that says what it is. */
const fileOf = ({ labels, meanings, files }: Thing, languages: readonly string[]) =>
    (chosen(meanings, languages) ?? chosen(labels, languages))?.file ?? [...files][0];
/** The same for one address, of all these files say, and whether it is a word there. */
export function wordFile(
    statements: Iterable<{ file: string; says: string; object: Term }>,
    languages: readonly string[],
) {
    const thing = new Thing();
    for (const { file, says, object } of statements) {
        noteWord(thing, says, object, file);
    }
    return { home: fileOf(thing, languages), isWord: !!thing.kind };
}
/** Whether it is a word that is shown: something says what kind it is, and it has an address of the project's or another's own. */
const isShown = (iri: string, { kind }: Thing) =>
    !!kind && !iri.startsWith('_:') && !iri.startsWith('http://www.w3.org/');
/** The words that show, of all the words files say in their order, each with every label it has. */
export function shownWords(statements: Iterable<{ iri: string; file: string; says: string; object: Term }>) {
    const things = new Map<string, Thing>();
    for (const { iri, file, says, object } of statements) {
        noteWord(of(things, iri, Thing), says, object, file);
    }
    return [...things].flatMap(([iri, thing]) => (isShown(iri, thing) ? [{ iri, labels: thing.labels }] : []));
}
/** What the rules files say of one thing. */
class Rule {
    shape = false;
    /** A class too, so that the rule is about itself. */
    itself = false;
    off = false;
    /** Whether it asks for something itself, beside its parts. */
    asks = false;
    messages: ErdenText[] = [];
    /** Each as `keyOf` has it. */
    targets = new Set<string>();
    parts = new Set<string>();
}
const keyOf = (kind: Kind, iri: string) => `${kind} ${iri}`;

/** Never between the two halves of a character. */
const cut = (text: string, most: number) =>
    text.length > most
        ? `${text
              .slice(0, most)
              .replace(/[\uD800-\uDBFF]$/, '')
              .trimEnd()}…`
        : text;
/**
 * The first in a language of the reader's, the one they want most first, each
 * as it is spoken where they are or anywhere else. Then in English, in none,
 * and the first there is.
 */
export function chosen<T extends ErdenText>(texts: readonly T[], languages: readonly string[]): T | undefined {
    for (const wanted of [...languages.map((tag) => tag.toLowerCase()), 'en']) {
        const language = wanted.split('-')[0]!;
        for (const fits of [
            (lang: string) => lang === wanted,
            (lang: string) => lang === language,
            (lang: string) => lang.startsWith(`${language}-`),
        ]) {
            const found = texts.find(({ lang = '' }) => fits(lang.toLowerCase()));
            if (found) {
                return found;
            }
        }
    }
    return texts.find(({ lang }) => !lang) ?? texts[0];
}

/**
 * What a file says otherwise than the text shown, `first`: in the same language
 * or, when the file has none in it, in the one the reader would get, if that can
 * be compared. In a language only this file has, it may be a translation.
 */
function others(texts: readonly Said[], first: Said | undefined, file: string, languages: readonly string[]) {
    const here = texts.filter((said) => said.file === file);
    const lang = here.some((said) => said.lang === first?.lang) ? first?.lang : chosen(here, languages)?.lang;
    const shown =
        lang === first?.lang ? [first] : texts.filter((said) => said.file === first?.file && said.lang === lang);
    return shown.length
        ? here.filter((said) => said.lang === lang && !shown.some((one) => one?.text === said.text))
        : [];
}

/** `languages`: those the reader reads, the one they want most first. `began` is told of each file as it is begun. */
export function wordsOf(
    files: Readonly<Record<string, string>>,
    languages: readonly string[],
    began: (file: string) => void = () => {},
): ErdenWords {
    const things = new Map<string, Thing>();
    const shapes = new Map<string, Rule>();
    /** Whether the files say more than this can show. */
    let rest = false;
    for (const file of erdenFilesInOrder(files)) {
        began(file);
        const isRules = file.endsWith(ERDEN_SHAPES_SUFFIX);
        for (const { subject, predicate, object } of new Parser({ format: 'text/turtle' }).parse(files[file]!)) {
            const kept = isRules
                ? noteRule(of(shapes, subject.id, Rule), predicate.value, object)
                : noteWord(of(things, subject.id, Thing), predicate.value, object, file);
            rest ||= !kept;
        }
    }

    const short = (text: string, most: number) => {
        rest ||= text.length > most;
        return cut(text, most);
    };
    const shortName = (iri: string) => short(lastName(iri) || iri, ERDEN_WORD_LIMITS.name);
    const textOf = ({ text, lang }: ErdenText, most: number = ERDEN_WORD_LIMITS.text): ErdenText => ({
        text: short(text, most),
        ...(text.length > most ? { cut: true } : {}),
        ...(lang ? { lang } : {}),
    });

    const words: { iri: string; thing: Thing; kind: Kind }[] = [];
    for (const [iri, thing] of things) {
        const { kind, kinds, labels, meanings } = thing;
        if (kind && isShown(iri, thing)) {
            words.push({ iri, thing, kind });
            rest ||= kinds.size > 1;
        } else {
            rest ||= !!kind || labels.length > 0 || meanings.length > 0;
        }
    }
    words.sort((a, b) => Number(a.kind === 'property') - Number(b.kind === 'property'));
    const shown = words.slice(0, ERDEN_WORD_LIMITS.words);
    const place = new Map(shown.map(({ iri }, i) => [iri, i]));
    const refTo = (iri: string): ErdenWordRef => {
        const label = chosen(things.get(iri)?.labels ?? [], languages);
        const word = place.get(iri);
        return {
            ...(label ? textOf(label, ERDEN_WORD_LIMITS.name) : { text: shortName(iri) }),
            ...(word === undefined ? {} : { word }),
        };
    };

    // Each rule's words once, however many words it is about.
    const rules = new Map<string, { at: number; text: ErdenText }>();
    const rulesOf = new Map<string, Set<number>>();
    /** Each rule that is about something, and each part of one. */
    const reached = new Set<string>();
    for (const [id, { shape, itself, targets }] of shapes) {
        const all = itself ? [...targets, keyOf('class', id)] : [...targets];
        // Erden passes over one that doesn't say it is a rule.
        if (!shape || !all.length) {
            continue;
        }
        const about: number[] = [];
        const seen = new Set([id]);
        for (const part of seen) {
            reached.add(part);
            const { off, asks, messages, parts } = shapes.get(part) ?? new Rule();
            if (off) {
                continue;
            }
            const first = chosen(messages, languages);
            rest ||= !first && (asks || !parts.size);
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
        for (const target of all) {
            const those = rulesOf.get(target) ?? new Set();
            rulesOf.set(target, those);
            for (const at of about) {
                those.add(at);
            }
        }
    }
    // A rule about no word that is here, or about nothing.
    const known = new Set(words.map(({ iri, kind }) => keyOf(kind, iri)));
    rest ||= [...rulesOf.keys()].some((target) => !known.has(target));
    rest ||= [...shapes.keys()].some((id) => !reached.has(id));

    const { rules: most } = ERDEN_WORD_LIMITS;
    const read = shown.map(({ iri, thing, kind }): ErdenWord => {
        const label = chosen(thing.labels, languages);
        const meaning = chosen(thing.meanings, languages);
        const file = fileOf(thing, languages)!;
        const broader = [...thing.broader[kind]];
        rest ||= broader.length > most;
        const kept = new Map<number, string>();
        const above = new Set([iri]);
        for (const each of above) {
            for (const rule of rulesOf.get(keyOf(kind, each)) ?? []) {
                if (!kept.has(rule)) {
                    kept.set(rule, each);
                }
            }
            for (const next of things.get(each)?.broader[kind] ?? []) {
                above.add(next);
            }
        }
        return {
            kind,
            iri,
            name: shortName(iri),
            ...(label ? { label: textOf(label) } : {}),
            ...(meaning ? { meaning: textOf(meaning) } : {}),
            file,
            also: [...thing.files]
                .map((where) => ({
                    file: where,
                    labels: others(thing.labels, label, where, languages).map((said) => textOf(said)),
                    meanings: others(thing.meanings, meaning, where, languages).map((said) => textOf(said)),
                }))
                .filter(({ file: where, labels, meanings }) => where !== file || labels.length || meanings.length),
            kindOf: broader.slice(0, most).map(refTo),
            rules: [...kept]
                .slice(0, most)
                .map(([rule, from]) => ({ rule, ...(from === iri ? {} : { from: refTo(from) }) })),
            moreRules: Math.max(0, kept.size - most),
        };
    });
    return {
        words: read,
        rules: [...rules.values()].map(({ text }) => text),
        moreWords: words.length - shown.length,
        rest,
    };
}

function of<T>(all: Map<string, T>, id: string, Made: new () => T): T {
    const one = all.get(id) ?? new Made();
    all.set(id, one);
    return one;
}

/** Keeps what one statement of a words file says; false when it isn't kept, and so for the files to say. */
function noteWord(thing: Thing, says: string, object: Term, file: string): boolean {
    const { value } = object;
    if (says === `${RDF}type`) {
        const kind = CLASSES.has(value) ? 'class' : PROPERTIES.has(value) ? 'property' : undefined;
        if (kind) {
            thing.kinds.add(kind);
            thing.files.add(file);
        }
        return !!kind;
    }
    if (says === `${RDFS}label` || says === `${RDFS}comment`) {
        if (object.termType !== 'Literal') {
            return false;
        }
        (says === `${RDFS}label` ? thing.labels : thing.meanings).push({ text: value, lang: object.language, file });
        thing.files.add(file);
        return true;
    }
    if (says === `${RDFS}subClassOf` || says === `${RDFS}subPropertyOf`) {
        const kind = says === `${RDFS}subClassOf` ? 'class' : 'property';
        thing.kinds.add(kind);
        thing.files.add(file);
        if (object.termType !== 'NamedNode') {
            return false;
        }
        thing.broader[kind].add(object.id);
        return true;
    }
    return false;
}

/** The same for a statement of a rules file. */
function noteRule(rule: Rule, says: string, object: Term): boolean {
    const { value } = object;
    const about = TARGETS.get(says);
    if (about) {
        rule.targets.add(keyOf(about, object.id));
    } else if (says === `${SH}property`) {
        rule.parts.add(object.id);
    } else if (says === `${SH}message` && object.termType === 'Literal') {
        rule.messages.push({ text: value, lang: object.language });
    } else if (says === `${SH}deactivated`) {
        rule.off = value === 'true' || value === '1';
        return !rule.off;
    } else if (says === `${RDF}type` && value === `${RDFS}Class`) {
        rule.itself = true;
    } else if (says === `${RDF}type`) {
        rule.shape ||= SHAPES.has(value);
        return SHAPES.has(value);
    } else {
        rule.asks ||= says !== `${SH}path`;
        return SAID_BY_MESSAGE.has(says);
    }
    return true;
}
