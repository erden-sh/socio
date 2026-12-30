import { expect, it } from 'vitest';

import { layoutSql, sqlTokens } from '@socio/shared/text/sql';

const SQL = `WITH q0 AS (SELECT t."from" AS f0, 'a, ''b'' AND ?1' AS x FROM "Order" AS t WHERE (f0 >= ?1 AND f0 IS NOT NULL)) SELECT max(f0) OVER (PARTITION BY x ORDER BY f0), 1.5e3 FROM q0 ORDER BY x`;

it('tells the pieces of a statement apart, and drops none', () => {
    const tokens = sqlTokens(SQL);
    expect(tokens.map(({ text }) => text).join('')).toBe(SQL);
    const of = (kind: string) => tokens.filter((token) => token.kind === kind).map(({ text }) => text);
    expect(of('string')).toEqual(["'a, ''b'' AND ?1'"]);
    expect(of('param')).toEqual(['?1']);
    expect(of('number')).toEqual(['1.5e3']);
    expect(of('name')).toEqual(expect.arrayContaining(['"from"', '"Order"', 'max', 'q0']));
    expect(of('keyword')).not.toContain('max');
});

it('gives each clause, column and condition its line, and changes nothing but space', () => {
    const text = layoutSql(SQL);
    expect(text.split('\n')).toEqual([
        'WITH q0 AS (',
        '  SELECT t."from" AS f0,',
        "      'a, ''b'' AND ?1' AS x",
        '  FROM "Order" AS t',
        '  WHERE (f0 >= ?1',
        '    AND f0 IS NOT NULL)',
        ')',
        'SELECT max(f0) OVER (PARTITION BY x ORDER BY f0),',
        '    1.5e3',
        'FROM q0',
        'ORDER BY x',
    ]);
    const pieces = (sql: string) => sqlTokens(sql).filter(({ kind }) => kind !== 'space');
    expect(pieces(text)).toEqual(pieces(SQL));
});
