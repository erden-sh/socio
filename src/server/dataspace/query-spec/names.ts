/**
 * The names a compiled statement gives its columns: a table's own column and
 * measure names where they can stand as they are, so that a person can read it.
 */

/** Words that can't name a column unquoted on SQLite or DuckDB, or that mean something else there. */
const RESERVED = new Set(
    `add all alter analyse analyze and anti any array as asc asof asymmetric at authorization autoincrement
    between binary both by case cast check collate collation column commit concurrently constraint create cross
    current_date current_time current_timestamp default deferrable delete desc describe distinct do drop else
    end escape except exists false fetch for foreign freeze from full glob group having ilike in index initially
    inner insert intersect into is isnull join lambda lateral leading left like limit natural not nothing
    notnull null offset on only or order outer overlaps pivot pivot_longer pivot_wider placing positional
    primary qualify raise references returning right select semi set show similar some summarize symmetric table
    tablesample then to trailing transaction true union unique unpack unpivot update using values variadic
    verbose when where window with`.split(/\s+/),
);
/** What the compiler and its dialects call their own: tables and columns, and `json_each`'s. */
const OWN =
    /^(?:[a-z]|[acfkmq]\d+|qe|k_r|c_[a-z]+\d*|rowid|oid|_rowid_|key|value|type|atom|id|parent|fullkey|path|json|root)$/;

/** Each name once, whatever its case: engines don't tell "Name" from "name". */
export class ColumnNames {
    private taken = new Set<string>();

    /** `wanted` in ASCII letters, digits and underscores, with a number when that is taken or not free to use. */
    claim(wanted: string): string {
        const plain = wanted
            .normalize('NFKD')
            .replace(/\p{M}+/gu, '')
            .replace(/\W+/g, '_')
            .replace(/^_+|_+$/g, '');
        const base = !plain ? 'column' : /^\d/.test(plain) ? `column_${plain}` : plain;
        let name = base;
        for (let n = 1; !this.free(name); n++) {
            name = `${base}_${n}`;
        }
        this.taken.add(name.toLowerCase());
        return name;
    }

    private free(name: string) {
        const lower = name.toLowerCase();
        return !this.taken.has(lower) && !RESERVED.has(lower) && !OWN.test(lower);
    }
}
