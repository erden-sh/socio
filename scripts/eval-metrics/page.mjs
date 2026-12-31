// What a person has to read after the metrics eval, on one page: each chat with
// its questions below it. It has no verdicts, neither the program's nor anyone's,
// so that two people can judge without seeing each other's. Their answers go into
// a file of their own, by the questions' ids (answerSheet).

const escaped = (text) =>
    String(text).replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );

/** The chats with something to read: `runs` is each run's results. A question's id is its run, case and number. */
const toRead = (runs) =>
    runs.flatMap((results, i) =>
        results
            .filter(({ read }) => read?.length)
            .map((one) => ({
                ...one,
                run: i + 1,
                questions: one.read.map((text, q) => ({ id: `${i + 1}-${one.name}-${q + 1}`, text })),
            })),
    );

/** An empty sheet to answer on: `answer` is yes, no or unsure. */
export const answerSheet = (runs) =>
    toRead(runs).flatMap(({ questions }) =>
        questions.map(({ id, text }) => ({ id, question: text, answer: '', why: '' })),
    );

const STYLE = `
:root { color-scheme: light dark; --line: #8884; --person: #2f6fde22; --ask: #d9960033; }
* { box-sizing: border-box; }
body { margin: 0 auto; max-width: 42rem; padding: 1rem; font: 1rem/1.5 system-ui, sans-serif; overflow-wrap: anywhere; }
h1 { font-size: 1.4rem; } h2 { font-size: 1.1rem; margin: 2.5rem 0 .75rem; padding-top: 1rem; border-top: 1px solid var(--line); }
.said { margin: .5rem 0; padding: .6rem .8rem; border: 1px solid var(--line); border-radius: .75rem; white-space: pre-wrap; }
.person { background: var(--person); margin-left: 2rem; }
.who { display: block; font-size: .85rem; font-weight: 600; }
ol { list-style: none; margin: 1rem 0 0; padding: 0; } li { margin: .5rem 0; padding: .6rem .8rem; background: var(--ask); border-radius: .75rem; }
code { font-size: .85rem; }`;

/** The page. Everything a model or a person wrote is shown as text, as it was written. */
export function readingPage(runs, about) {
    const chats = toRead(runs);
    const count = chats.reduce((sum, { questions }) => sum + questions.length, 0);
    const said = (who, text) =>
        `<div class="said ${who === 'Person' ? 'person' : ''}"><span class="who">${who}</span>${escaped(text)}</div>`;
    return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Metrics eval: replies to read</title>
<style>${STYLE}</style>
<h1>Metrics eval: replies to read</h1>
<p>${chats.length} chats, ${count} questions. Answer each with yes, no or unsure, by its id.</p>
<p class="said">${escaped(about)}</p>
${chats
    .map(
        ({ run, name, about: what, turns, error, questions }) => `<section>
<h2>Run ${run}, ${escaped(name)}: ${escaped(what)}</h2>
${turns.map(({ message, reply }) => said('Person', message) + said('Socio', reply || '(nothing)')).join('\n')}
${error ? '<p>The chat could not go on after this.</p>' : ''}
<ol>${questions.map(({ id, text }) => `<li><code>${escaped(id)}</code><br>${escaped(text)}</li>`).join('')}</ol>
</section>`,
    )
    .join('\n')}
</html>
`;
}
