/**
 * Markdown with its tables' padding taken out: the formatter
 * aligns every table's columns with runs of spaces and dashes, which a
 * person never sees and a model pays for. Only rows of a GFM table outside
 * code blocks change: the spaces next to an unescaped `|` (cell padding,
 * which a table's parser trims anyway) become one, and each run of dashes
 * in a delimiter row becomes `---`, its colons kept. The cells, their
 * alignment and everything else read exactly the same.
 */
export function compactMarkdownTables(markdown: string): string {
    let fence: string | undefined;
    return markdown
        .split('\n')
        .map((line) => {
            const opens = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
            if (opens) {
                if (!fence) {
                    fence = opens[1];
                } else if (opens[1]![0] === fence[0] && opens[1]!.length >= fence.length && !opens[2]!.trim()) {
                    fence = undefined;
                }
                return line;
            }
            if (fence || !/^ {0,3}\|/.test(line)) {
                return line;
            }
            const row = DELIMITER_ROW.test(line) ? line.replace(/-{3,}/g, '---') : line;
            return row.replace(/ {2,}(?=\|)/g, ' ').replace(/(?<!\\)\| {2,}/g, '| ');
        })
        .join('\n');
}

/** A table's delimiter row: `| --- | :---: |`, pipes around cells of dashes and colons. */
const DELIMITER_ROW = /^ {0,3}\|?(?: *:?-+:? *\|)+ *(?::?-+:? *)?$/;
