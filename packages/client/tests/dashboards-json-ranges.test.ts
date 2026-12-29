import { expect, it } from 'vitest';

import { salesDashboard } from '@socio/shared/dashboards/definition-fixtures';

import { locatePaths } from '../src/modules/dashboards/json-ranges';

// Where the server's problems land in the definition's text.

const at = (text: string, path: string) => {
    const range = locatePaths(text, [path])[0]!;
    return text.slice(range.start, range.end);
};

it('marks a plain value itself and a block or list by its key', () => {
    const text = '{ "title": "Acme \\"A\\"", "n": -1.5e3, "rows": [ { "blocks": ["a", true] }, [7] ] }';
    expect(at(text, '$.title')).toBe('"Acme \\"A\\""');
    expect(at(text, '$.n')).toBe('-1.5e3');
    expect(at(text, '$.rows')).toBe('"rows"');
    expect(at(text, '$.rows[0]')).toBe('{');
    expect(at(text, '$.rows[0].blocks[1]')).toBe('true');
    expect(at(text, '$.rows[1][0]')).toBe('7');
    expect(at(text, '$')).toBe('{');
});

it('reads quoted keys, and the last of a key written twice', () => {
    const text = '{"a": {"b.c": 1, "d\\"e": 2}, "x": 3, "x": 4}';
    expect(at(text, '$.a["b.c"]')).toBe('1');
    expect(at(text, '$.a["d\\"e"]')).toBe('2');
    expect(at(text, '$.x')).toBe('4');
    // What the earlier one held is gone with it, whatever replaced it.
    for (const later of ['{"other": 1}', '[]', '"plain"']) {
        const twice = `{"blocks": {"intro": {"markdown": "old", "list": [1]}, "intro2": 5}, "blocks": ${later}}`;
        const last = locatePaths(twice, ['$.blocks'])[0]!;
        for (const path of ['$.blocks.intro.markdown', '$.blocks.intro.list[0]', '$.blocks.intro2']) {
            expect(locatePaths(twice, [path])[0], `${path} in ${later}`).toEqual(last);
        }
        expect(last.start).toBeGreaterThan(twice.indexOf('5}'));
    }
});

it('points a missing field at the nearest thing around it', () => {
    const text = '{"blocks": {"kpis": {"type": "tiles"}}}';
    expect(at(text, '$.blocks.kpis.tiles[0].measure')).toBe('"kpis"');
    expect(at(text, '$.blocks.kpis["odd key"]')).toBe('"kpis"');
    expect(at(text, '$.sources')).toBe('{');
});

it('finds every value of a real definition, and never throws on a broken text', () => {
    const text = JSON.stringify(salesDashboard, null, 2);
    const walk = (value: unknown, path: string): void => {
        if (value && typeof value === 'object') {
            for (const [key, child] of Object.entries(value)) {
                walk(child, Array.isArray(value) ? `${path}[${key}]` : `${path}.${key}`);
            }
        } else {
            expect(at(text, path), path).toBe(JSON.stringify(value));
        }
    };
    walk(salesDashboard, '$');
    for (let end = 0; end < text.length; end += 97) {
        expect(locatePaths(text.slice(0, end), ['$.blocks'])).toHaveLength(1);
    }
    expect(locatePaths('{ nope: [,}', ['$.x'])).toHaveLength(1);
});
