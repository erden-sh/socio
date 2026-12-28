import { specPath } from '@socio/shared/dataset-query/spec';

/** Where something is in the text: offsets, `end` exclusive. */
export interface TextRange {
    start: number;
    end: number;
}

/**
 * Each value of a JSON text by its path, written as the server writes a
 * problem's (`specPath`): a plain value's own range, and an object's or
 * list's key (its opening bracket when it has none), so a mark points at a
 * line instead of covering a block. The text must parse; of a key written
 * twice, the last one counts, as in `JSON.parse`.
 */
function jsonRanges(text: string): Map<string, TextRange> {
    const ranges = new Map<string, TextRange>();
    let at = 0;
    /** Records a value; one written before under the same key goes, with all it held. */
    const record = (path: string, range: TextRange) => {
        if (ranges.has(path)) {
            for (const known of ranges.keys()) {
                if (known.startsWith(`${path}.`) || known.startsWith(`${path}[`)) {
                    ranges.delete(known);
                }
            }
        }
        ranges.set(path, range);
    };
    const space = () => {
        while (/\s/.test(text.charAt(at))) {
            at++;
        }
    };
    /** Past the string that starts here. */
    const string = (): TextRange => {
        const start = at++;
        while (at < text.length && text[at] !== '"') {
            at += text[at] === '\\' ? 2 : 1;
        }
        return { start, end: ++at };
    };
    const value = (path: (string | number)[], key?: TextRange) => {
        space();
        const start = at;
        const open = text[at];
        if (open !== '{' && open !== '[') {
            if (open === '"') {
                string();
            } else {
                while (at < text.length && !/[\s,\]}]/.test(text.charAt(at))) {
                    at++;
                }
            }
            record(specPath(path), { start, end: at });
            return;
        }
        record(specPath(path), key ?? { start, end: start + 1 });
        at++;
        space();
        for (let index = 0; at < text.length && text[at] !== '}' && text[at] !== ']'; index++) {
            if (open === '{') {
                const name = string();
                space();
                at++; // the colon
                value([...path, JSON.parse(text.slice(name.start, name.end)) as string], name);
            } else {
                value([...path, index]);
            }
            space();
            if (text[at] === ',') {
                at++;
                space();
            }
        }
        at++;
    };
    value([]);
    return ranges;
}

/** The path one step up: `$.a[0]` of `$.a[0].b`, `$.a` of `$.a["b.c"]`. */
const parentPath = (path: string) =>
    path.replace(/(?:\.[A-Za-z_$][A-Za-z0-9_$]*|\[\d+\]|\["(?:[^"\\]|\\.)*"\]|[^.[\]]+|.)$/, '');

/**
 * Where each path points in the text. A path the text doesn't have (a
 * missing field) points at the nearest thing around it that it does.
 */
export function locatePaths(text: string, paths: readonly string[]): TextRange[] {
    let ranges = new Map<string, TextRange>();
    try {
        ranges = jsonRanges(text);
    } catch {
        // Edited into something that isn't JSON since: everything points at its start.
    }
    return paths.map((path) => {
        for (let at = path; at; at = parentPath(at)) {
            const range = ranges.get(at);
            if (range) {
                return range;
            }
        }
        return ranges.get('$') ?? { start: 0, end: 0 };
    });
}
