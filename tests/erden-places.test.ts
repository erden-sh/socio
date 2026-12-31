/** Where a project's files say something of an address (`places.ts`), and what becomes of a check that can't be told. */
import { EventEmitter } from 'node:events';

import { afterEach, expect, it, vi } from 'vitest';

import { statedAs } from '../src/server/erden/names.js';
import { placesIn } from '../src/server/erden/places.js';
import { filesNames, filesPlaces, filesProblems, filesWords } from '../src/server/erden/reader.js';

/** Stands in for the reader's process: it says only what a test has it say, and ends only when it is killed. */
class Reader extends EventEmitter {
    killed = false;
    send() {}
    kill() {
        if (!this.killed) {
            this.killed = true;
            this.emit('exit');
        }
    }
}
const readers: Reader[] = [];
vi.mock('node:child_process', () => ({
    fork: () => {
        const reader = new Reader();
        readers.push(reader);
        return reader;
    },
}));
afterEach(() => {
    vi.useRealTimers();
    readers.length = 0;
});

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

it('finds the line of a value however the file writes it, and only when there is one such line', () => {
    const XSD = 'http://www.w3.org/2001/XMLSchema#';
    const at = (path: string, term: string, files: Record<string, string>, about = 'Pen') => {
        const one = { about: `https://example.com/words#${about}`, path: `https://example.com/words#${path}`, term };
        const place = placesIn(files, new Set(), undefined, [one]).get(statedAs(one));
        return place && `${place.file} ${place.line}`;
    };
    const head = '@prefix : <https://example.com/words#> . @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .\n';
    const file = `${head}:Pen a :Thing ;
    :price 0120 ,
        1.50 ;
    :said """Two
lines, "so"."""@en-GB ,
        "caf\\u00e9" ;
    :on "2026-01-01"^^xsd:date
        ;
    :true true ; :next
        :Ink ;
    :twice 5 .
:Pen :twice 5 .
# :Pen :price 7 .
:Ink :price 8 .`;
    const files = { 'a.ttl': file, 'a.shapes.ttl': `${head}:Pen :price 9 .` };
    for (const [path, term, line] of [
        ['price', `"0120"^^<${XSD}integer>`, 3],
        ['price', `"1.50"^^<${XSD}decimal>`, 4],
        ['said', '"Two\\nlines, \\"so\\"."@en-gb', 5],
        ['said', '"café"', 7],
        ['on', `"2026-01-01"^^<${XSD}date>`, 8],
        ['true', `"true"^^<${XSD}boolean>`, 10],
        ['next', '<https://example.com/words#Ink>', 11],
    ] as const) {
        expect([term, at(path, term, files)]).toEqual([term, `a.ttl ${line}`]);
    }
    for (const [path, term, about] of [
        // The same number written otherwise, or of another kind or language, isn't what the file says.
        ['price', `"120"^^<${XSD}integer>`],
        ['price', '"0120"'],
        ['said', '"café"@fr'],
        // Twice: either could be meant.
        ['twice', `"5"^^<${XSD}integer>`],
        // Only a comment, another thing or the rules say it.
        ['price', `"7"^^<${XSD}integer>`],
        ['price', `"8"^^<${XSD}integer>`],
        ['price', `"9"^^<${XSD}integer>`],
        ['next', '<https://example.com/words#Pen>', 'Ink'],
        // Not a term at all, or more than one.
        ['price', '120'],
        ['price', '<'],
        ['price', `"0120"^^<${XSD}integer> . <a:b> <a:b> <a:b>`],
    ] as const) {
        expect([term, at(path, term, files, about)]).toEqual([term, undefined]);
    }
    const both = { 'a.ttl': `${head}:Pen :price 3 .`, 'b.ttl': `${head}\n:Pen :price 3, 4 .` };
    expect(at('price', `"3"^^<${XSD}integer>`, both)).toBeUndefined();
    expect(at('price', `"4"^^<${XSD}integer>`, both)).toBe('b.ttl 3');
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

it('gives no lines, and no refusal, once the reader has had its time', async () => {
    vi.useFakeTimers();
    const how: string[] = [];
    const places = filesPlaces({ 'a.ttl': '' }, ['a'], { readMs: 1_000, ended: (end) => how.push(end) });
    await vi.advanceTimersByTimeAsync(0);
    const [reader] = readers;
    // It begins with the file, and never answers.
    reader!.emit('message', { file: 'a.ttl' });
    await vi.advanceTimersByTimeAsync(999);
    expect(reader!.killed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(reader!.killed).toBe(true);
    expect(await places).toEqual(new Map());
    expect(how).toEqual(['slow']);
});

it('knows no names once the reader has had its time', async () => {
    vi.useFakeTimers();
    const names = filesNames({ 'a.ttl': '' }, ['A'], { readMs: 1_000 });
    await vi.advanceTimersByTimeAsync(0);
    readers[0]!.emit('message', { file: 'a.ttl' });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(readers[0]!.killed).toBe(true);
    expect(await names).toBeUndefined();
});

it('gives no lines, and no refusal, to whoever finds too many waiting', async () => {
    vi.useFakeTimers();
    const place = { file: 'a.ttl', line: 1 };
    const asked = Array.from({ length: 11 }, () => filesPlaces({ 'a.ttl': '' }, ['a']));
    const told: number[] = [];
    asked.forEach((places, n) => void places.then(() => told.push(n)));
    await vi.advanceTimersByTimeAsync(0);
    // Only the last two are told: no reader has answered the first, nor will until it is told to.
    expect(told).toEqual([9, 10]);
    expect(await Promise.all(asked.slice(9))).toEqual([new Map(), new Map()]);
    for (let n = 1; n <= 9; n++) {
        await vi.advanceTimersByTimeAsync(0);
        // One at a time: the next starts when this one is done.
        expect(readers).toHaveLength(n);
        readers[n - 1]!.emit('message', { file: 'a.ttl' });
        readers[n - 1]!.emit('message', { answer: [['a', place]] });
        expect(await asked[n - 1]).toEqual(new Map([['a', place]]));
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(readers).toHaveLength(9);
});

it('gives no words once the reader has had its time, and keeps nobody from saving meanwhile', async () => {
    vi.useFakeTimers();
    const words = filesWords({ 'a.ttl': '' }, ['en-US'], { readMs: 1_000 });
    const lines = filesPlaces({ 'a.ttl': '' }, ['a']);
    const saved = filesProblems({ 'a.ttl': '' });
    await vi.advanceTimersByTimeAsync(0);
    // The words' and the save's: the lines wait for the words.
    expect(readers).toHaveLength(2);
    const [reading, saving] = readers;
    reading!.emit('message', { file: 'a.ttl' });
    saving!.emit('message', { file: 'a.ttl' });
    saving!.emit('message', { answer: [] });
    expect(await saved).toEqual([]);
    expect(reading!.killed).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await words).toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(readers).toHaveLength(3);
    readers[2]!.emit('message', { answer: [] });
    expect(await lines).toEqual(new Map());
});
