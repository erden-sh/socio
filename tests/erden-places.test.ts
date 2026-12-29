/** Where a project's files say something of an address (`places.ts`), and what becomes of a check that can't be told. */
import { expect, it } from 'vitest';

import { placesIn } from '../src/server/erden/places.js';
import { filesPlaces } from '../src/server/erden/reader.js';

it('finds an address against the base in force', () => {
    const find = (file: string, ...names: string[]) => {
        const places = placesIn({ 'a.ttl': file }, new Set(names.map((name) => `https://example.com/${name}`)));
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
    expect(find(said, ...names)).toEqual([3, 4, 7, 8, 8, 8, 8, 9, 9]);
});

it('tells two addresses apart that a browser takes for one', () => {
    const said = `@base <https://example.com/a/b> .
<../Café> a <https://example.com/Thing> .
<https://example.com/Caf%C3%A9> a <https://example.com/Thing> .`;
    const all = ['https://example.com/Café', 'https://example.com/Caf%C3%A9'];
    const places = placesIn({ 'a.ttl': said }, new Set(all));
    expect(all.map((address) => places.get(address)?.line)).toEqual([2, 3]);
});

it.each(['\n', '\r', '\r\n'])('counts the lines that end with %j', (end) => {
    const file = ['@prefix : <https://example.com/words#> .', '# :Pen', '', ':Pen a :Thing .'].join(end);
    const places = placesIn({ 'a.ttl': file }, new Set(['https://example.com/words#Pen']));
    expect([...places.values()]).toEqual([{ file: 'a.ttl', line: 4 }]);
});

it('finds an address as it is meant', () => {
    const file = String.raw`@prefix : <https://example.com/x#v1-> .
:a\/b\. a :T .
<https://example.com/x#Caf\u00e9> a :T .`;
    const places = placesIn(
        { 'a.ttl': file },
        new Set(['https://example.com/x#v1-a/b.', 'https://example.com/x#Café']),
    );
    expect([...places.values()].map(({ line }) => line)).toEqual([2, 3]);
});

it('finds where something is first said of an address, else where it is first named', () => {
    const files = {
        'a.ttl': `@prefix ex: <https://example.com/x#> .
PREFIX : <https://example.com/words#>
# :Pen ex:Pen
:Shop :sells :Pen, ex:Pen, "x" . :Cup a :Thing .
:Pen a :Thing .`,
        'b.ttl': `@prefix : <https://example.com/x#> .\n<https://example.com/words#Shop> a :Pen .\n:Pen a :Thing .\n:Pen :is :Red`,
    };
    const all = ['words#Pen', 'words#Shop', 'words#Cup', 'x#Pen', 'words#sells', 'x#Red', 'words#No'];
    const places = placesIn(files, new Set(all.map((name) => `https://example.com/${name}`)));
    expect([...places].map(([iri, { file, line }]) => `${iri.slice(20)} ${file}:${line}`).sort()).toEqual([
        'words#Cup a.ttl:4',
        'words#Pen a.ttl:5',
        'words#Shop a.ttl:4',
        'words#sells a.ttl:4',
        'x#Pen b.ttl:3',
        'x#Red b.ttl:4',
    ]);
});

it('finds what stands on a line of its own, after a long string and within brackets', () => {
    const file = `@prefix : <https://example.com/words#> .
:Shop :says """one
two :Pen """ ;
    :has [
        :sells :Pen ;
    ] .`;
    const places = placesIn({ 'a.ttl': file }, new Set(['https://example.com/words#Pen']));
    expect([...places.values()]).toEqual([{ file: 'a.ttl', line: 5 }]);
});

it('keeps what it found before a file that can’t be read', () => {
    const files = {
        'a.ttl': '<https://example.com/a> a <https://example.com/T> .',
        'b.ttl': '<https://example.com/b> a "',
    };
    const places = placesIn(files, new Set(['https://example.com/a', 'https://example.com/b']));
    expect([...places.keys()]).toEqual(['https://example.com/a']);
});

it('gives no lines, and no refusal, when the files take too long or too many wait', async () => {
    const files = { 'a.ttl': '<https://example.com/a> a <https://example.com/T> .' };
    const ask = (readMs?: number) =>
        filesPlaces(files, ['https://example.com/a'], readMs === undefined ? {} : { readMs });
    expect((await ask()).get('https://example.com/a')).toEqual({ file: 'a.ttl', line: 1 });
    expect(await ask(0)).toEqual(new Map());
    const all = await Promise.all(Array.from({ length: 11 }, () => ask()));
    expect(all.map(({ size }) => size)).toEqual([...Array(9).fill(1), 0, 0]);
}, 60_000);
