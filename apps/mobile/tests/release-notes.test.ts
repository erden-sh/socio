import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

// TestFlight's "What to Test" takes 4,000 characters, and the upload cuts an entry that is longer: its last items
// never reach a tester. So a build's entry stops short of that while it can still be changed.

const MOST = 3_900;
const notes = readFileSync(join(import.meta.dirname, '../RELEASE-NOTES.md'), 'utf8');

/** Each entry's heading and its text as the upload sends it: without the heading, bold marks and backticks. */
const entriesOf = (markdown: string) =>
    markdown
        .split(/^(?=## )/m)
        .filter((part) => part.startsWith('## '))
        .map((part) => {
            const [heading = '', ...lines] = part.split('\n');
            const text = lines
                .join('\n')
                .replace(/\*\*(.+?)\*\*/g, '$1')
                .replaceAll('`', '')
                .replace(/\n{3,}/g, '\n\n')
                .trim();
            return { heading, length: [...text].length };
        });
/** Those whose build isn't uploaded yet: its heading has no build number. */
const tooLong = (markdown: string) =>
    entriesOf(markdown).filter(({ heading, length }) => !/\(build \d+\b/.test(heading) && length > MOST);

it('keeps what a coming build asks testers to check within what TestFlight shows', () => {
    expect(entriesOf(notes).length).toBeGreaterThan(10);
    expect(tooLong(notes)).toEqual([]);
});

it('counts as the upload does, and leaves the builds that are out alone', () => {
    const entry = (heading: string, length: number) => `## ${heading}\n\n**${'a'.repeat(length - 1)}** \`…\`\n\n\n\n`;
    const [one] = entriesOf(entry('0.2.9 (unreleased)', 20));
    // Nineteen letters, a space and the "…": neither its marks nor the lines around it.
    expect(one).toEqual({ heading: '## 0.2.9 (unreleased)', length: 21 });
    const long = ['0.2.9 (unreleased)', '0.2.8 (build pending)', '0.2.7 (build 5422, 2026-12-23)'];
    const headings = (length: number) =>
        tooLong(long.map((heading) => entry(heading, length)).join('')).map(({ heading }) => heading);
    expect(headings(MOST - 1)).toEqual([]);
    expect(headings(MOST)).toEqual(['## 0.2.9 (unreleased)', '## 0.2.8 (build pending)']);
});
