/** What someone changed in a project's files, and what somebody else saved meanwhile (`edits.ts`). */
import { expect, it } from 'vitest';

import { drafted, draftKind, meanwhile, withDraft } from '../src/modules/erden/edits';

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
