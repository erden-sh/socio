/**
 * Exports the app asks for, asks about, and then fetches (analytics-87): a
 * page can say how one goes, instead of a request that just takes long. Each
 * is its person's alone, and goes when they stop asking: their page is closed.
 */
import { randomUUID } from 'node:crypto';

import { DataError } from '@socio/foundation/dataspace/data-error';
import type { DatasetExportState } from '@socio/shared/data-types';

import type { DatasetExports, ExportAsk, ExportFile } from './exports.js';

interface Asked {
    userId: string;
    ask: ExportAsk;
    state: DatasetExportState['state'];
    file?: ExportFile;
    error?: unknown;
    abort: AbortController;
    timer?: ReturnType<typeof setTimeout>;
}

const gone = () => new DataError('This export isn’t there any more. Export it again.', 404, 'dataspace.export_gone');

export class AskedExports {
    private readonly all = new Map<string, Asked>();

    constructor(
        private readonly exports: Pick<DatasetExports, 'run'>,
        /** How long one stays that nobody asks about; a page in the background asks once a minute. */
        private readonly leaseMs = 2 * 60_000,
    ) {}

    begin(userId: string, ask: ExportAsk): DatasetExportState {
        const id = randomUUID();
        const one: Asked = { userId, ask, state: 'waiting', abort: new AbortController() };
        this.all.set(id, one);
        this.keep(id, one);
        this.exports
            .run(ask, one.abort.signal, () => {
                one.state = 'making';
            })
            .then(
                (file) => {
                    if (this.all.get(id) !== one) {
                        return file.discard();
                    }
                    one.file = file;
                    one.state = 'ready';
                    this.keep(id, one);
                },
                (error: unknown) => {
                    one.error = error;
                },
            )
            .catch(() => undefined);
        return { id, state: one.state };
    }

    /**
     * How the person's export goes, or why it failed, its file's refusal
     * included: a browser that downloads it tells the page nothing. Asking keeps
     * it, until its end was told.
     */
    state(userId: string, id: string): DatasetExportState {
        const one = this.of(userId, id);
        if (one.error) {
            this.drop(id, one);
            throw one.error;
        }
        if (one.state === 'taken') {
            this.drop(id, one);
        } else {
            this.keep(id, one);
        }
        return { id, state: one.state };
    }

    /**
     * Gives a finished file through `hand`, which takes it. What refuses it
     * ends it; after another failure, such as a busy database, it is still there.
     * Either end is kept for the page to hear (`state`).
     */
    give<T>(userId: string, id: string, hand: (ask: ExportAsk, file: ExportFile) => T): T {
        const one = this.of(userId, id);
        const { file } = one;
        if (!file) {
            throw gone();
        }
        try {
            const given = hand(one.ask, file);
            one.state = 'taken';
            delete one.file;
            this.keep(id, one);
            return given;
        } catch (error) {
            if (error instanceof DataError) {
                one.error = error;
                file.discard().catch(() => undefined);
                delete one.file;
                this.keep(id, one);
            }
            throw error;
        }
    }

    /** The person doesn't want it any more. */
    cancel(userId: string, id: string) {
        this.drop(id, this.of(userId, id));
    }

    private of(userId: string, id: string): Asked {
        const one = this.all.get(id);
        if (!one || one.userId !== userId) {
            throw gone();
        }
        return one;
    }

    private keep(id: string, one: Asked) {
        clearTimeout(one.timer);
        one.timer = setTimeout(() => this.drop(id, one), this.leaseMs);
        one.timer.unref();
    }

    private drop(id: string, one: Asked) {
        clearTimeout(one.timer);
        this.all.delete(id);
        one.abort.abort();
        one.file?.discard().catch(() => undefined);
    }
}
