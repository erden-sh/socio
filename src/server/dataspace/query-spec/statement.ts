import { layoutSql, sqlTokens } from '@socio/shared/text/sql';

import type { RanStatement } from '../contract.js';

import type { SqlParam } from './compile.js';

/** A bound value as the engine's own text for what it was bound as. */
function literal(value: SqlParam, engine: RanStatement['engine']): string {
    if (value === null) {
        return 'NULL';
    }
    if (typeof value === 'string') {
        const quoted = value.split('\0').map((part) => `'${part.replaceAll("'", "''")}'`);
        return quoted.length > 1
            ? `(${quoted.join(` || ${engine === 'sqlite' ? 'char' : 'chr'}(0) || `)})`
            : quoted[0]!;
    }
    let text: string;
    if (engine === 'duckdb') {
        const whole = Number.isInteger(value) && Math.abs(value) < 2 ** 127;
        text = whole ? String(BigInt(value)) : `CAST(${value} AS DOUBLE)`;
    } else {
        // SQLite is given every number as a real one: a whole one would divide without its fraction.
        text = /[.e]/.test(String(value)) ? String(value) : `${value}.0`;
    }
    return value < 0 ? `(${text})` : text;
}

/**
 * The statement as a person reads and copies it: each part with its values in
 * place and over lines. The parts joined by a line break are the statement.
 */
export function ranStatement(
    engine: RanStatement['engine'],
    steps: RanStatement['steps'],
    params: readonly SqlParam[],
): RanStatement {
    const readable = steps.map(({ step, sql }, i) => {
        const filled = sqlTokens(sql)
            .map(({ kind, text }) => (kind === 'param' ? literal(params[Number(text.slice(1)) - 1]!, engine) : text))
            .join('');
        return { step, sql: `${i ? '' : 'WITH RECURSIVE '}${layoutSql(filled)}${i < steps.length - 2 ? ',' : ''}` };
    });
    return { engine, steps: readable };
}
