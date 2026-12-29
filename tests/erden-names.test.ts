/** The names a project's files may declare (`names.ts`), and how long looking for them holds the server. */
import { Parser } from 'n3';
import { expect, it } from 'vitest';

import { knownNames, placesOf } from '../src/server/erden/names.js';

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

it('finds an address against the base in force, as Erden’s parser reads it', async () => {
    const find = async (file: string, ...names: string[]) => {
        const places = await placesOf({ 'a.ttl': file }, new Set(names.map((name) => `https://example.com/${name}`)));
        return names.map((name) => places.get(`https://example.com/${name}`)?.line);
    };
    const said = `BASE <https://example.com/words>
PREFIX : <https://example.com/words#>
:Pen a :Thing .
<#Cup> a :Thing .
@base <https://example.com/a/b/c?d#e> .
@prefix r: <#> .
r:Ink a :Thing .
<x> a <> . </y> a <?q> .
<../z> a <//example.com/w> .`;
    const names = ['words#Pen', 'words#Cup', 'a/b/c?d#Ink', 'a/b/x', 'a/b/c?d', 'y', 'a/b/c?q', 'a/z', 'w'];
    expect(await find(said, ...names)).toEqual([3, 4, 7, 8, 8, 8, 8, 9, 9]);
    // Those are the addresses the parser gives.
    const parsed = new Parser({ format: 'text/turtle' })
        .parse(said)
        .flatMap((quad) => [quad.subject.id, quad.object.id]);
    expect(parsed).toEqual(expect.arrayContaining(names.map((name) => `https://example.com/${name}`)));
});

it('reads every base and relative address as Erden’s parser does', async () => {
    const bases = [
        'https://example.com/a/b',
        'https://example.com/a/../b/./c?d=/e#f',
        'http://example.com:80/a/b/',
        'https://EXAMPLE.com',
        'https://example.com/é/%C3%A9/',
        'urn:x:y',
    ];
    const written =
        '|x|./x|../x|../../../x|x/../y/.|x/..|/x|/x/../y|//other.example.com/x|?q=../z|#f|../Café|Caf\\u00e9|%7Ex'.split(
            '|',
        );
    for (const base of bases) {
        const file = [`@base <${base}> .`, ...written.map((address) => `<${address}> a <https://example.com/T> .`)];
        const said = [...file, `@base <../deep/> .`, `@prefix p: <x/../y#> .`, `p:z a <> .`].join('\n');
        const terms = new Parser({ format: 'text/turtle' }).parse(said).map((quad) => quad.subject.value);
        const places = await placesOf({ 'a.ttl': said }, new Set(terms));
        // One statement to a line, from the second; the last is after two declarations.
        const first = terms.map((term) => terms.indexOf(term) + 2 + (terms.indexOf(term) === written.length ? 2 : 0));
        expect(
            terms.map((term) => places.get(term)?.line),
            base,
        ).toEqual(first);
    }
});

it('tells two addresses apart that a browser takes for one', async () => {
    const said = `@base <https://example.com/a/b> .
<../Café> a <https://example.com/Thing> .
<https://example.com/Caf%C3%A9> a <https://example.com/Thing> .`;
    const all = ['https://example.com/Café', 'https://example.com/Caf%C3%A9'];
    const places = await placesOf({ 'a.ttl': said }, new Set(all));
    expect(all.map((address) => places.get(address)?.line)).toEqual([2, 3]);
});

it.each(['\n', '\r', '\r\n'])('counts the lines that end with %j', async (end) => {
    const file = ['@prefix : <https://example.com/words#> .', '# :Pen', '', ':Pen a :Thing .'].join(end);
    const places = await placesOf({ 'a.ttl': file }, new Set(['https://example.com/words#Pen']));
    expect([...places.values()]).toEqual([{ file: 'a.ttl', line: 4 }]);
});

it('finds an address as it is meant', async () => {
    const file = String.raw`@prefix : <https://example.com/x#v1-> .
:a\/b\. a :T .
<https://example.com/x#Caf\u00e9> a :T .`;
    const places = await placesOf(
        { 'a.ttl': file },
        new Set(['https://example.com/x#v1-a/b.', 'https://example.com/x#Café']),
    );
    expect([...places.values()].map(({ line }) => line)).toEqual([2, 3]);
});

it('finds where something is first said of an address, else where it is first named', async () => {
    const files = {
        'a.ttl': `@prefix ex: <https://example.com/x#> .
PREFIX : <https://example.com/words#>
# :Pen ex:Pen
:Shop :sells :Pen, ex:Pen, "x" . :Cup a :Thing .
:Pen a :Thing .`,
        'b.ttl': `@prefix : <https://example.com/x#> .\n<https://example.com/words#Shop> a :Pen .\n:Pen a :Thing .\n:Pen :is :Red`,
    };
    const all = ['words#Pen', 'words#Shop', 'words#Cup', 'x#Pen', 'words#sells', 'x#Red', 'words#No'];
    const places = await placesOf(files, new Set(all.map((name) => `https://example.com/${name}`)));
    expect([...places].map(([iri, { file, line }]) => `${iri.slice(20)} ${file}:${line}`).sort()).toEqual([
        'words#Cup a.ttl:4',
        'words#Pen a.ttl:5',
        'words#Shop a.ttl:4',
        'words#sells a.ttl:4',
        'x#Pen b.ttl:3',
        'x#Red b.ttl:4',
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
        'bases.ttl': `@base <https://example.com/> .\n${lines('@base <a/> . <b> a <c> .\n').slice(0, 200_000)}`,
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
    await placesOf(files, new Set(['https://example.com/nowhere', 'a']));
    await new Promise((resolve) => setTimeout(resolve, 5));
    clearInterval(timer);
    // About 10 ms, with room for a busy machine.
    expect(longest).toBeLessThan(50);
});
