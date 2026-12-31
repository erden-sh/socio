/** What someone changed in a project's files, and what somebody else saved meanwhile (`edits.ts`). */
import { expect, it } from 'vitest';

import { startOf } from '@socio/shared/erden/example';

import { drafted, draftKind, lineNow, meanwhile, withDraft } from '../src/modules/erden/edits';

const FILES = { 'a.ttl': 'a', 'b.ttl': 'b', 'c.ttl': 'c' };

it('keeps only what differs from the save', () => {
    let drafts = withDraft(FILES, {}, 'a.ttl', 'A');
    drafts = withDraft(FILES, drafts, 'b.ttl', null);
    drafts = withDraft(FILES, drafts, 'new.ttl', '');
    expect(drafts).toEqual({ 'a.ttl': 'A', 'b.ttl': null, 'new.ttl': '' });
    expect(drafted(FILES, drafts)).toEqual({ 'a.ttl': 'A', 'c.ttl': 'c', 'new.ttl': '' });
    const kinds = Object.entries(drafts).map(([path, text]) => draftKind(FILES, path, text));
    expect(kinds).toEqual(['changed', 'removed', 'new']);
    drafts = withDraft(FILES, withDraft(FILES, drafts, 'a.ttl', 'a'), 'b.ttl', 'b');
    expect(withDraft(FILES, drafts, 'new.ttl', null)).toEqual({});
});

it('tells the files both changed from those only one did', () => {
    const now = { 'a.ttl': 'theirs', 'b.ttl': 'same', 'd.ttl': 'd' };
    const drafts = { 'a.ttl': 'mine', 'b.ttl': 'same', 'c.ttl': 'mine', 'e.ttl': 'e' };
    expect(meanwhile(FILES, now, drafts)).toEqual({
        // Both wrote the same in `b.ttl`: no draft anymore, and nothing to choose.
        drafts: { 'a.ttl': 'mine', 'c.ttl': 'mine', 'e.ttl': 'e' },
        both: ['a.ttl', 'c.ttl'],
        others: ['d.ttl'],
    });
    expect(meanwhile(FILES, { 'a.ttl': 'a', 'b.ttl': 'b' }, { 'c.ttl': null })).toEqual({
        drafts: {},
        both: [],
        others: [],
    });
    expect(meanwhile(FILES, { ...FILES, 'c.ttl': 'theirs' }, { 'c.ttl': null }).both).toEqual(['c.ttl']);
});

it.each([
    ['above a change', 'a\nb\nc', 'a\nb\nC', 1, 1, true],
    ['below lines that are new', 'a\nb\nc', 'new\nnew\na\nb\nc', 2, 4, true],
    ['below one that is gone', 'a\nb\nc', 'b\nc', 3, 2, true],
    ['between two changes', 'a\nb\nc\nd', 'A\nnew\nb\nc\nD', 3, 4, true],
    ['with another line ending', 'a\r\nb\r\n', 'new\na\nb\n', 2, 3, true],
    ['changed itself', 'a\nb\nc', 'a\nB\nc', 2, 2, false],
    ['gone', 'a\nb', 'a', 2, 1, false],
    ['one of several alike, between changes', 'a\nx\nx\nd', 'A\nx\nx\nx\nD', 3, 3, false],
    ['past the end', 'a', 'a', 9, 9, false],
])('finds a line again: %s', (_, before, now, line, at, same) => {
    expect(lineNow(before, now, line)).toEqual({ line: at, same });
});

it('starts a file with the prefixes it will need', () => {
    expect(startOf('a.ttl', 'https://example.com/w#')).toBe(
        '@prefix : <https://example.com/w#> .\n@prefix owl: <http://www.w3.org/2002/07/owl#> .\n@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .\n\n',
    );
    expect(startOf('a.shapes.ttl', 'https://example.com/w#')).toContain('@prefix sh: <http://www.w3.org/ns/shacl#> .');
});
