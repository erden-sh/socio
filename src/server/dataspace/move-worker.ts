/**
 * The process that moves tables out of a dataset (`table-move.ts`), started by
 * `moves.ts`. It holds the source until it is told how the app's database went.
 * Whatever ends it before that undoes its half: SQLite rolls the source back.
 */
import {
    finishMove,
    type HeldSource,
    holdSource,
    isBusy,
    type MoveReply,
    type MoveTask,
    type MoveWord,
    SourceKeepsChanging,
    syncToDisk,
} from './table-move.js';

/** Nobody may keep others from writing to a dataset for longer, whatever became of the server. */
const HELD_MS = 30_000;
/** How often it tries to commit, for half a second each, before it leaves it to `finishMoves`. */
const COMMITS = 15;

const say = (reply: MoveReply) => process.send!(reply);
process.on('disconnect', () => process.exit());
const words: MoveWord[] = [];
let heard: () => void = () => {};
const word = async (wanted: MoveWord) => {
    while (!words.includes(wanted)) {
        await new Promise<void>((resolve) => (heard = resolve));
    }
    // Each is good for one time.
    words.splice(words.indexOf(wanted), 1);
};

async function run(task: MoveTask) {
    if (task.kind === 'finish') {
        task.durable.forEach(syncToDisk);
        say({ step: 'over', left: finishMove(task.source, task.moving, task.mark) });
        return;
    }
    const held: HeldSource = await holdSource(
        task,
        async () => {
            say({ step: 'ready' });
            await word('hold');
        },
        () => say({ step: 'again' }),
    );
    const late = setTimeout(() => process.exit(), HELD_MS);
    say({ step: 'held', mark: held.mark ?? null });
    await word('commit');
    clearTimeout(late);
    // The new dataset is saved, but a power cut could still undo that: the app's
    // database doesn't wait for the disk. The source's tables go only after it.
    task.durable.forEach(syncToDisk);
    // Between two tries who waits to read gets in.
    for (let attempt = 0; attempt < COMMITS; attempt++) {
        const left = held.commit();
        if (left !== 'busy') {
            say({ step: 'over', left });
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    say({ step: 'over', left: 'busy' });
}

process.once('message', (task: MoveTask) => {
    process.on('message', (said: MoveWord) => {
        words.push(said);
        heard();
    });
    run(task).catch((error: unknown) =>
        say({
            step: 'failed',
            busy: isBusy(error) || error instanceof SourceKeepsChanging,
            error: String(error instanceof Error ? error.message : error).slice(0, 300),
        }),
    );
});
