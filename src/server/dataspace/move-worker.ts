/**
 * The process that moves tables out of a dataset (`table-move.ts`), started by
 * `moves.ts`. It holds the source until it is told how the app's database went.
 * Whatever ends it before that undoes its half: SQLite rolls the source back.
 */
import {
    finishMove,
    HELD_MS,
    type HeldSource,
    holdSource,
    isBusy,
    type MoveReply,
    type MoveTask,
    type MoveWord,
    SourceKeepsChanging,
    syncToDisk,
} from './table-move.js';

/** How often it tries to commit, for half a second each, before it leaves it to a later `finish`. */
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

/** Tries until the source gives its tables up; between two tries who waits to read gets in. */
async function settle(attempt: () => 'done' | 'changed' | 'busy') {
    for (let tries = 0; tries < COMMITS; tries++) {
        const left = attempt();
        if (left !== 'busy') {
            return left;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return 'busy' as const;
}

async function run(task: MoveTask) {
    if (task.kind === 'finish') {
        setTimeout(() => process.exit(), HELD_MS);
        task.durable.forEach(syncToDisk);
        say({ step: 'over', left: await settle(() => finishMove(task.source, task.moving, task.mark)) });
        return;
    }
    // The server stops this process in time too (`moves.ts`); this is for when it's gone.
    let late: ReturnType<typeof setTimeout> | undefined;
    const held: HeldSource = await holdSource(
        task,
        async () => {
            say({ step: 'ready' });
            await word('hold');
            late = setTimeout(() => process.exit(), HELD_MS);
        },
        () => {
            clearTimeout(late);
            say({ step: 'again' });
        },
    );
    say({ step: 'held', mark: held.mark ?? null });
    await word('commit');
    // The new dataset is saved, but a power cut could still undo that: the app's
    // database doesn't wait for the disk. The source's tables go only after it.
    task.durable.forEach(syncToDisk);
    say({ step: 'over', left: await settle(held.commit) });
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
