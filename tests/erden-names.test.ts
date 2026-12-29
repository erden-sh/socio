/** The names a project's files may declare (`names.ts`), and how long looking for them holds the server. */
import { expect, it } from 'vitest';

import { knownNames } from '../src/server/erden/names.js';

const among = async (file: string, turtle: string, ...names: string[]) => {
    const known = await knownNames({ [file]: turtle }, new Set(names));
    return names.filter((name) => known.has(name));
};

it('knows every name in the words, but for those in a string or a comment', async () => {
    const words = `:A a :B, <https://example.com/x#C> . # :No1
        :D :e "a \\" :No2 # x", 'it :No3', """two " lines
        :No4 \\""" :No5""", 1.5, :f\\,g . <https://example.com/H/> :i ex:j:k.`;
    const names = ['A', 'B', 'C', 'D', 'e', 'f,g', 'i', 'j:k'];
    expect(await among('w.ttl', words, ...names, 'No1', 'No2', 'No3', 'No4', 'No5', '5')).toEqual(names);
});

it('knows among the rules only what something is said of', async () => {
    const rules = `:R sh:targetClass :No1 ; sh:property [ sh:class :No2 ] ; sh:in ( :No3 :A ), :No4.
        :S sh:targetClass
          :No5 # why
          , <https://example.com/x#No6> . :B a owl:Class . :C<https://example.com/p>:No7 .`;
    // `:No3` is before another one in a list: in doubt, it is known.
    expect(await among('r.shapes.ttl', rules, 'R', 'S', 'B', 'C', 'No1', 'No2', 'No4', 'No5', 'No6', 'No7')).toEqual([
        'R',
        'S',
        'B',
        'C',
    ]);
});

it('knows a name as it is meant, not as it is written', async () => {
    const said = String.raw`@prefix p: <https://example.com/x#v1-> .
        :a\/Slash a :T . :a\#Hash a :T . :Dot\. a :T . p:Tail a :T . <https://example.com/x#Caf\u00e9> a :T .
        <https://example.com/x#\U0001F600> a :T .
        :End a owl:Class.`;
    const names = ['Slash', 'Hash', 'Dot.', 'v1-Tail', 'Café', '😀', 'End'];
    for (const file of ['w.ttl', 'r.shapes.ttl']) {
        expect(await among(file, said, ...names), file).toEqual(names);
    }
});

it('puts what a prefix’s address ends in before its names, however long, until another declaration', async () => {
    const long = 'x'.repeat(300);
    const said = `@prefix : <https://example.com/words#v1-> .
        PREFIX l: <https://example.com/words#${long}>
        : <http://www.w3.org/2000/01/rdf-schema#label> "Words" . :Thing a :T . l:Thing a :T .
        @prefix : <https://example.com/words#v2-> . :Other a :T .`;
    const names = ['v1-Thing', `${long}Thing`, 'v2-Other'];
    for (const file of ['w.ttl', 'r.shapes.ttl']) {
        expect(await among(file, said, ...names, 'labelThing', 'v1-Other', 'v2-Thing'), file).toEqual(names);
    }
});

it('makes no copy of the wanted names for each prefix', async () => {
    let copies = 0;
    class Counted extends Set<string> {
        override [Symbol.iterator]() {
            copies++;
            return super[Symbol.iterator]();
        }
    }
    const wanted = new Counted(Array.from({ length: 2000 }, (_, i) => `v-Thing${i}`));
    const prefixes = Array.from({ length: 5000 }, (_, i) => `@prefix p${i}: <https://example.com/x#v-> .\n`);
    const known = await knownNames({ 'w.ttl': `${prefixes.join('')}p4999:Thing7 a p0:Thing8 .` }, wanted);
    expect([...known].sort()).toEqual(['v-Thing7', 'v-Thing8']);
    // 5,000 of them took hundreds of MB.
    expect(copies).toBeLessThan(3);
});

it('holds the server for a moment only, on the biggest project there is', async () => {
    const lines = (line: string) => line.repeat(Math.floor((256 * 1024) / line.length));
    const files = {
        'names.ttl': lines(':a :b :c .\n'),
        'comments.ttl': `:a # x\n${lines('#\n')} a :b .`,
        'prefixes.ttl': Array.from(
            { length: 5000 },
            (_, i) => `@prefix p${i}: <https://example.com/#x> . p${i}:a a p${i}:b .\n`,
        ).join(''),
        'tails.ttl': `@prefix p: <https://example.com/#${'x'.repeat(30_000)}> .\n${'p:a a p:b .\n'.repeat(15_000)}`,
        'strings.ttl': `:a :b """${lines('" \\" x ')}""" .`,
        'long.ttl': `<https://example.com/${'x'.repeat(100_000)}/> a :b . :a${'.'.repeat(100_000)}b a :b .`,
        'rules.shapes.ttl': lines(':R sh:targetClass :Produkt ; a sh:NodeShape .\n'),
    };
    let last = performance.now();
    let longest = 0;
    const timer = setInterval(() => {
        longest = Math.max(longest, performance.now() - last);
        last = performance.now();
    }, 1);
    const wanted = Array.from({ length: 1000 }, (_, i) => `x${i}`).concat('x'.repeat(40_000));
    await knownNames(files, new Set(wanted));
    await new Promise((resolve) => setTimeout(resolve, 5));
    clearInterval(timer);
    // About 10 ms, with room for a busy machine.
    expect(longest).toBeLessThan(50);
});
