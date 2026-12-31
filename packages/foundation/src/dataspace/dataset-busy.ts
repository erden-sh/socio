import { DataError } from './data-error.js';

/** `VIEW_WRITE_CODES.datasetBusy`, which the web and the phone word. */
const BUSY = 'dataspace.dataset_busy';
/**
 * Seconds a caller waits before it sends again what met a busy dataset. The
 * Factory plugin stops trying once its waits pass 5 s in all.
 */
const RETRY_SECONDS = 2;

/**
 * Another connection held the dataset file's lock for as long as this one
 * may wait (a long read, and a write's commit waits for readers). Whatever
 * it was didn't happen, a write's transaction is rolled back, so the same
 * request may be sent again.
 */
export const datasetBusy = () =>
    new DataError('This data is in use right now, so that didn’t go through. Try again in a moment.', 503, BUSY);

/** Whether an error is `datasetBusy`: what was asked surely didn't happen. */
export const isDatasetBusy = (error: unknown) => error instanceof DataError && error.code === BUSY;

/** The headers a data error's answer has beside its body: how soon to send again what met a busy dataset. */
export const dataErrorHeaders = (error: { readonly code?: unknown }): Record<string, string> =>
    error.code === BUSY ? { 'Retry-After': String(RETRY_SECONDS) } : {};
