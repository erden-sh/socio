import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { expect, it } from 'vitest';

// Erden UI's palettes color a destructive Button or Badge by its slot
// (`[data-slot=button]`, `[data-slot=badge]`). A data-slot given to one
// replaces that slot, so it loses those colors: a page names its Button or
// Badge with data-part instead.

const src = join(import.meta.dirname, '../src');

function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
            return files(path);
        }
        return path.endsWith('.tsx') ? [path] : [];
    });
}

// Button, Badge or a component named after them (ChatIconButton).
const opening = /<((?:[A-Z]\w*)?(?:Button|Badge))\b/g;

/** A JSX tag's attributes from `from`: up to its `>` outside braces. */
function attributes(text: string, from: number): string {
    let depth = 0;
    for (let index = from; index < text.length; index++) {
        const char = text[index];
        if (char === '{') {
            depth++;
        } else if (char === '}') {
            depth--;
        } else if (char === '>' && depth === 0) {
            return text.slice(from, index);
        }
    }
    return text.slice(from);
}

it('leaves Button and Badge their own data-slot', () => {
    const found: string[] = [];
    for (const path of files(src)) {
        const text = readFileSync(path, 'utf8');
        const at = (index: number) => `${relative(src, path)}:${text.slice(0, index).split('\n').length}`;
        for (const match of text.matchAll(opening)) {
            const end = match.index + match[0].length;
            const own = attributes(text, end);
            if (/\sdata-slot=/.test(own)) {
                found.push(`${at(match.index)} <${match[1]}>`);
            }
            // With asChild, its child is the element and keeps the child's slot.
            const child = /^\s*<[\w.]+\b/.exec(text.slice(end + own.length + 1));
            if (/\basChild\b/.test(own) && child) {
                const from = end + own.length + 1 + child[0].length;
                if (/\sdata-slot=/.test(attributes(text, from))) {
                    found.push(`${at(match.index)} <${match[1]} asChild>`);
                }
            }
        }
    }
    expect(found).toEqual([]);
});
