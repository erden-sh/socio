/** The names a project's files may declare (`names.ts`), and how long looking for them holds the server. */
import { expect, it } from 'vitest';

import { knownNames, placesOf } from '../src/server/erden/names.js';

const among = async (file: string, turtle: string, ...names: string[]) => {
    const known = await knownNames({ [file]: turtle });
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

it('holds the server for a moment only, on the biggest project there is', async () => {
    const lines = (line: string) => line.repeat(Math.floor((256 * 1024) / line.length));
    const files = {
        'names.ttl': lines(':a :b :c .\n'),
        'comments.ttl': `:a # x\n${lines('#\n')} a :b .`,
        'strings.ttl': `:a :b """${lines('" \\" x ')}""" .`,
        'rules.shapes.ttl': lines(':R sh:targetClass :Produkt ; a sh:NodeShape .\n'),
    };
    let last = performance.now();
    let longest = 0;
    const timer = setInterval(() => {
        longest = Math.max(longest, performance.now() - last);
        last = performance.now();
    }, 1);
    await knownNames(files);
    await placesOf(files, new Set(['https://example.com/nowhere', 'a']));
    await new Promise((resolve) => setTimeout(resolve, 5));
    clearInterval(timer);
    // About 10 ms, with room for a busy machine.
    expect(longest).toBeLessThan(50);
});
