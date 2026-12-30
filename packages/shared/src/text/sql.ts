/**
 * SQL as the pieces a screen colors, web and phone alike, and laid out over
 * lines. Both know the statements Socio writes: keywords in capitals, names
 * quoted or not, no comments.
 */
export type SqlTokenKind = 'keyword' | 'name' | 'string' | 'number' | 'param' | 'mark' | 'space';
export interface SqlToken {
    kind: SqlTokenKind;
    text: string;
}

const PIECES =
    /('(?:[^']|'')*')|("(?:[^"]|"")*"|[A-Za-z_]\w*)|(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([?$]\d+)|(\s+)|([\s\S])/gu;
const KEYWORDS = new Set(
    `ALL AND AS ASC BETWEEN BY CASE CAST CROSS CURRENT DATE DESC DISTINCT ELSE END EXISTS FALSE FOLLOWING FROM GLOB GROUP
    IN INTERVAL IS JOIN LATERAL LEFT LIKE LIMIT MATERIALIZED NOT NULL NULLS ON OR ORDER OVER PARTITION PRECEDING
    RECURSIVE ROW ROWS SELECT THEN TRUE UNBOUNDED UNION WHEN WHERE WITH`.split(/\s+/),
);

/** The pieces joined are the text itself. */
export function sqlTokens(sql: string): SqlToken[] {
    return [...sql.matchAll(PIECES)].map(([text, string, name, number, param, space]) => ({
        kind: string
            ? 'string'
            : name
              ? KEYWORDS.has(name)
                  ? 'keyword'
                  : 'name'
              : number
                ? 'number'
                : param
                  ? 'param'
                  : space
                    ? 'space'
                    : 'mark',
        text,
    }));
}

/** What starts a line of its own in a query. */
const CLAUSES = new Set(['SELECT', 'FROM', 'WHERE', 'GROUP', 'ORDER', 'LIMIT', 'UNION', 'CROSS', 'LEFT']);

/** The same statement with a line for each clause, column and condition: only the space between its pieces changes. */
export function layoutSql(sql: string): string {
    const tokens = sqlTokens(sql).filter(({ kind }, i, all) => kind !== 'space' || (i > 0 && i < all.length - 1));
    const next = (i: number) => tokens.slice(i + 1, i + 3).find(({ kind }) => kind !== 'space')?.text;
    /** The open parentheses: whether one holds a query, and is in its list of columns, or holds a WHERE's conditions. */
    const open = [{ query: true, columns: false, conditions: false }];
    let text = '';
    let last = '';
    const line = (more = 0) => {
        const depth = open.filter(({ query }) => query).length - 1;
        text = text.trimEnd();
        text += text ? `\n${' '.repeat(depth * 2 + more)}` : '';
    };
    tokens.forEach((token, i) => {
        const at = open.at(-1)!;
        if (token.kind === 'space') {
            text += /\s$/.test(text) ? '' : ' ';
            return;
        }
        if (token.text === '(') {
            open.push({ query: next(i) === 'SELECT', columns: false, conditions: last === 'WHERE' });
        } else if (token.text === ')' && open.length > 1) {
            open.pop();
            if (at.query) {
                line();
            }
        } else if (token.kind === 'keyword' && at.query && CLAUSES.has(token.text) && tokens[i + 1]?.text !== '(') {
            line();
            at.columns = token.text === 'SELECT';
        } else if (token.text === 'AND' && at.conditions) {
            line(2);
        }
        text += token.text;
        if (token.text === ',' && at.query && at.columns) {
            line(4);
        }
        last = token.text;
    });
    return text;
}
