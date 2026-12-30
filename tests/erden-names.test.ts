/** The names a project's files may declare (`known-names.ts`). */
import { expect, it } from 'vitest';

import { namesIn } from '../src/server/erden/known-names.js';

const PREFIXES = `@prefix : <https://example.com/w#> . @prefix ex: <https://example.com/x#> .
@prefix owl: <http://www.w3.org/2002/07/owl#> . @prefix sh: <http://www.w3.org/ns/shacl#> .
`;
const among = (file: string, turtle: string, ...names: string[]) => {
    const known = namesIn({ [file]: PREFIXES + turtle }, new Set(names));
    return names.filter((name) => known.has(name));
};

it('knows every name in the words, but for those in a string or a comment', () => {
    const words = `:A a :B, <https://example.com/x#C> . # :No1
        :D :e "a \\" :No2 # x", 'it :No3', """two " lines
        :No4 \\""" :No5""", 1.5, :f\\,g . <https://example.com/H/> :i ex:j:k.`;
    const names = ['A', 'B', 'C', 'D', 'e', 'f,g', 'i', 'j:k'];
    expect(among('w.ttl', words, ...names, 'No1', 'No2', 'No3', 'No4', 'No5', '5')).toEqual(names);
});

it('knows among the rules only what something is said of', () => {
    const rules = `:R sh:targetClass :No1 ; sh:property [ sh:class :No2 ] ; sh:in ( :No3 :A ), :No4.
        :S sh:targetClass
          :No5 # why
          , <https://example.com/x#No6> . :B a owl:Class . :C<https://example.com/p>:No7 .`;
    const names = ['R', 'S', 'B', 'C'];
    const not = ['A', 'No1', 'No2', 'No3', 'No4', 'No5', 'No6', 'No7'];
    expect(among('r.shapes.ttl', rules, ...names, ...not)).toEqual(names);
});

it('knows a name as it is meant, not as it is written', () => {
    const said = String.raw`@prefix p: <https://example.com/x#v1-> .
        :a\/Slash a :T . :a\#Hash a :T . :Dot\. a :T . p:Tail a :T . <https://example.com/x#Caf\u00e9> a :T .
        <https://example.com/x#\U0001F600> a :T .
        :End a owl:Class.`;
    const names = ['Slash', 'Hash', 'Dot.', 'v1-Tail', 'Café', '😀', 'End'];
    for (const file of ['w.ttl', 'r.shapes.ttl']) {
        expect(among(file, said, ...names), file).toEqual(names);
    }
});

it('puts what a prefix’s address ends in before its names, however long, until another declaration', () => {
    const long = 'x'.repeat(300);
    const said = `@prefix : <https://example.com/words#v1-> .
        PREFIX l: <https://example.com/words#${long}>
        : <http://www.w3.org/2000/01/rdf-schema#label> "Words" . :Thing a :T . l:Thing a :T .
        @prefix : <https://example.com/words#v2-> . :Other a :T .`;
    const names = ['v1-Thing', `${long}Thing`, 'v2-Other'];
    for (const file of ['w.ttl', 'r.shapes.ttl']) {
        expect(among(file, said, ...names, 'labelThing', 'v1-Other', 'v2-Thing'), file).toEqual(names);
    }
});
